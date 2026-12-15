import { NextRequest } from "next/server";
import { listarUsuarios } from "@/lib/auth";
import { carregarDados, salvarDados, listarCondominios, salvarCondominios } from "@/lib/dados";
import { criarAviso, PLANO_VALORES_MENSAIS, escolherCondominioParaAtivacao } from "@/lib/vendedores";

/**
 * Webhook do Mercado Pago (notificações de assinatura).
 * Precisa da variável MP_ACCESS_TOKEN configurada no projeto Vercel.
 * Sem ela, a notificação é apenas registrada e a ativação aguarda a configuração.
 *
 * Anti-ambiguidade (preço por volume, 14/12/2026): uma administradora pode
 * assinar vários condomínios pagando com o MESMO e-mail. A ativação casa
 * pelo e-mail do pagador, então a escolha do condomínio segue esta ordem:
 *   1. o condomínio já vinculado a ESTE preapproval (renotificação);
 *   2. o mais antigo SEM assinatura ativa e SEM preapproval vinculado;
 *   3. o mais antigo com assinatura cancelada (reassinatura com novo
 *      preapproval);
 *   4. se todos já tiverem assinatura ativa, NÃO ativa nada e registra erro
 *      — nunca ativa o mesmo condomínio duas vezes para preapprovals
 *      diferentes em silêncio.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const tipo = body?.type || body?.topic;
  const id = body?.data?.id || body?.resource?.split("/").pop();
  if (tipo !== "preapproval" || !id) {
    return Response.json({ ok: true, ignorado: true });
  }
  const token = process.env.MP_ACCESS_TOKEN;
  if (!token) {
    return Response.json({ ok: true, pendente: "MP_ACCESS_TOKEN não configurado" });
  }
  const res = await fetch(`https://api.mercadopago.com/preapproval/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!res.ok) return Response.json({ ok: false }, { status: 400 });
  const pre = await res.json();
  if (pre.status !== "authorized") {
    return Response.json({ ok: true, status: pre.status });
  }
  const email = pre.payer_email as string | undefined;
  if (!email) return Response.json({ ok: true, semEmail: true });
  const usuarios = await listarUsuarios();
  const sindicos = usuarios.filter(
    (u) => u.email.toLowerCase() === email.toLowerCase() && u.papel === "sindico",
  );
  if (sindicos.length === 0) return Response.json({ ok: true, usuarioNaoEncontrado: true });

  // Candidatos: condomínios dos síndicos com esse e-mail, mais antigo primeiro.
  const condominios = await listarCondominios();
  const idsCandidatos = [...new Set(sindicos.map((u) => u.condominioId))];
  const candidatos = condominios
    .filter((c) => idsCandidatos.includes(c.id))
    .sort((a, b) => String(a.criadoEm).localeCompare(String(b.criadoEm)));
  if (candidatos.length === 0) return Response.json({ ok: true, condominioNaoEncontrado: true });

  const preapprovalId = String(id);
  const escolhido = escolherCondominioParaAtivacao(candidatos, preapprovalId);
  if (!escolhido) {
    console.error(
      "webhook MP: pagador com todos os condomínios já assinados — ativação recusada para não duplicar.",
      { email, preapprovalId, candidatos: candidatos.map((c) => c.id) },
    );
    return Response.json({ ok: true, ignorado: true, motivo: "todos-ja-assinados" });
  }
  if (candidatos.length > 1) {
    console.error("webhook MP: pagador com vários condomínios — ativando o escolhido pela regra anti-ambiguidade.", {
      email,
      preapprovalId,
      escolhido: escolhido.id,
      candidatos: candidatos.map((c) => c.id),
    });
  }

  const dados = await carregarDados(escolhido.id);
  if (!dados) return Response.json({ ok: true, condominioNaoEncontrado: true });
  // Cancelamento não se desfaz sozinho: se a assinatura está cancelada E a
  // notificação é do MESMO preapproval que foi cancelado (ex.: renovação
  // em trânsito), ignora. Um preapproval DIFERENTE é uma nova assinatura
  // (o condomínio assinou de novo) e pode ativar normalmente — a ativação
  // só acontece por este webhook, então bloquear por status sozinho
  // impediria qualquer reassinatura.
  if (
    dados.condominio.assinaturaStatus === "cancelada" &&
    dados.condominio.assinaturaPreapprovalId &&
    dados.condominio.assinaturaPreapprovalId === preapprovalId
  ) {
    return Response.json({ ok: true, ignorado: true, motivo: "assinatura-cancelada" });
  }
  const planoId = String(pre.preapproval_plan_id || "");
  const valorMensal = PLANO_VALORES_MENSAIS[planoId];
  if (planoId && valorMensal === undefined) {
    console.error("webhook MP: preapproval_plan_id desconhecido — valor mensal não gravado.", {
      planoId,
      preapprovalId,
      condominioId: dados.condominio.id,
    });
  }
  dados.condominio.assinaturaStatus = "ativa";
  dados.condominio.assinaturaPreapprovalId = preapprovalId;
  dados.condominio.assinaturaPlanoId = planoId;
  if (valorMensal !== undefined) dados.condominio.assinaturaValorMensal = valorMensal;
  // Início da assinatura (primeiro pagamento): base da janela de 24 meses
  // da comissão do vendedor. Só marca uma vez.
  const primeiraAtivacao = !dados.condominio.assinaturaInicio;
  if (!dados.condominio.assinaturaInicio) {
    dados.condominio.assinaturaInicio = new Date().toISOString();
  }
  await salvarDados(dados);
  const c = condominios.find((x) => x.id === dados.condominio.id);
  if (c) {
    c.assinaturaStatus = "ativa";
    c.assinaturaPreapprovalId = preapprovalId;
    c.assinaturaPlanoId = planoId;
    if (valorMensal !== undefined) c.assinaturaValorMensal = valorMensal;
    if (!c.assinaturaInicio) c.assinaturaInicio = dados.condominio.assinaturaInicio;
    await salvarCondominios(condominios);
  }
  // Avisa o vendedor que a assinatura ativou (a comissão começou) — só na primeira vez.
  if (primeiraAtivacao && dados.condominio.vendedorId) {
    try {
      await criarAviso(dados.condominio.vendedorId, "assinatura_ativa", `Assinatura ativa: ${dados.condominio.nome}`, "A comissão de 50% começou a contar.");
    } catch {}
  }
  return Response.json({ ok: true, ativado: true, condominioId: dados.condominio.id });
}
