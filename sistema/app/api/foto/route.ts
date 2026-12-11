import { NextRequest } from "next/server";
import { usuarioDaSessao } from "@/lib/auth";

// Serve fotos de ocorrências, que ficam no Blob PRIVADO (a URL guardada
// termina em ?download=1). O <img> não autentica, então o servidor
// busca o arquivo com o token do Blob e devolve os bytes. Só aceita
// URLs do Blob da Vercel (host público ou privado) e só para usuário logado.
//
// SEGURANÇA (XSS armazenado): o Content-Type NUNCA é repassado do Blob.
// Só 3 tipos de imagem são servidos — e só se os bytes conferirem com o
// tipo (magic bytes). Qualquer outro conteúdo (HTML, SVG, PDF, ou imagem
// com MIME falsificado) sai como download genérico
// (application/octet-stream + attachment) e nunca é renderizado na
// origem do app. Junto com `nosniff`, nenhum arquivo subido vira script
// na sessão de quem abre a foto.
//
// Por que não `attachment` para tudo: o painel exibe a foto da ocorrência
// num <img> — com attachment o navegador não renderiza e a foto quebra.
// Imagem real servida como image/* + nosniff é igualmente segura.
const TIPOS_IMAGEM = new Set(["image/jpeg", "image/png", "image/webp"]);

function magicBytesOk(bytes: Uint8Array, tipo: string): boolean {
  if (tipo === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (tipo === "image/png") {
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return bytes.length >= 8 && png.every((b, i) => bytes[i] === b);
  }
  if (tipo === "image/webp") {
    return (
      bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && // "RIFF"
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50 // "WEBP"
    );
  }
  return false;
}

export async function GET(req: NextRequest) {
  const usuario = await usuarioDaSessao();
  if (!usuario) {
    return new Response("Faça login.", { status: 401 });
  }
  const u = req.nextUrl.searchParams.get("u");
  if (!u) {
    return new Response("Falta a foto.", { status: 400 });
  }
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    return new Response("URL inválida.", { status: 400 });
  }
  if (url.protocol !== "https:" || !url.hostname.endsWith(".blob.vercel-storage.com")) {
    return new Response("URL não permitida.", { status: 400 });
  }
  url.searchParams.delete("download");
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const res = await fetch(
    url.toString(),
    token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  );
  if (!res.ok) {
    return new Response("Foto não encontrada.", { status: res.status });
  }
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const tipoDeclarado = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  // Imagem de verdade (tipo permitido E bytes conferem): serve inline com
  // o Content-Type forçado — o <img> do painel continua funcionando.
  if (TIPOS_IMAGEM.has(tipoDeclarado) && magicBytesOk(bytes, tipoDeclarado)) {
    return new Response(buf, {
      headers: {
        "Content-Type": tipoDeclarado,
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=3600",
      },
    });
  }
  // Todo o resto: download genérico, nunca renderizado na origem do app.
  return new Response(buf, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": 'attachment; filename="arquivo"',
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
