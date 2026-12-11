import { NextRequest } from "next/server";
import { put } from "@vercel/blob";
import { usuarioDaSessao } from "@/lib/auth";

// Só imagens são aceitas como "foto" (ocorrência, comprovante, boleto).
// A validação usa o MIME declarado E os magic bytes do arquivo — a
// extensão do nome não vale nada sozinha (um .html renomeado para .jpg
// continua sendo HTML). Sem isso, um arquivo HTML subido como foto seria
// servido na origem do app e executaria script com a sessão de quem
// abrisse a foto (XSS armazenado — ver /api/foto).
type TipoImagem = "image/jpeg" | "image/png" | "image/webp";
const EXTENSAO: Record<TipoImagem, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const TAMANHO_MAXIMO = 5 * 1024 * 1024; // 5 MB

/** Confere os magic bytes do início do arquivo com o tipo declarado. */
function magicBytesOk(bytes: Uint8Array, tipo: TipoImagem): boolean {
  if (tipo === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (tipo === "image/png") {
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return bytes.length >= 8 && png.every((b, i) => bytes[i] === b);
  }
  // WebP: "RIFF" + 4 bytes de tamanho + "WEBP".
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && // "RIFF"
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50 // "WEBP"
  );
}

export async function POST(req: NextRequest) {
  const usuario = await usuarioDaSessao();
  if (!usuario) {
    return Response.json({ ok: false, erro: "Faça login." }, { status: 401 });
  }
  const form = await req.formData();
  const arquivo = form.get("foto") as File | null;
  if (!arquivo) {
    return Response.json({ ok: false, erro: "Nenhuma foto enviada." }, { status: 400 });
  }
  // Validação ANTES de qualquer chamada ao Blob: arquivo ruim é rejeitado
  // com 400 mesmo quando o upload está indisponível (sem token).
  if (arquivo.size > TAMANHO_MAXIMO) {
    return Response.json({ ok: false, erro: "A foto deve ter no máximo 5 MB." }, { status: 400 });
  }
  const tipo = arquivo.type as TipoImagem;
  if (!EXTENSAO[tipo]) {
    return Response.json({ ok: false, erro: "Envie uma foto em JPG, PNG ou WebP." }, { status: 400 });
  }
  // O MIME declarado pelo cliente pode ser falsificado: confere o conteúdo real.
  const inicio = new Uint8Array(await arquivo.slice(0, 12).arrayBuffer());
  if (!magicBytesOk(inicio, tipo)) {
    return Response.json({ ok: false, erro: "O arquivo não é uma imagem válida (JPG, PNG ou WebP)." }, { status: 400 });
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return Response.json({ ok: false, erro: "Upload de fotos indisponível no momento." }, { status: 500 });
  }
  // A extensão vem do tipo validado, nunca do nome do arquivo.
  const ext = EXTENSAO[tipo];
  // Pasta opcional ("fotos" ou "anexos") só para organizar o Blob.
  const pasta = form.get("pasta") === "anexos" ? "anexos" : "fotos";
  const nome = `${pasta}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  // O store do Blob é PRIVADO e rejeita upload público ("Cannot use public
  // access on a private store"). A foto fica privada e é servida pelo
  // proxy /api/foto, que busca o arquivo com o token no servidor — o
  // painel usa o proxy para URLs com ?download=1 (ver srcFoto).
  let blob;
  try {
    blob = await put(nome, arquivo, { access: "private", addRandomSuffix: true });
  } catch (e) {
    console.error("upload foto falhou:", e);
    return Response.json({ ok: false, erro: "Falha no envio da foto. Tente novamente." }, { status: 500 });
  }
  return Response.json({ ok: true, url: blob.downloadUrl });
}
