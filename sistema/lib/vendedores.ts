import crypto from "crypto";
import { cookies } from "next/headers";
import { readJSON, writeJSON, hojeISO } from "./store";
import { hashSenha, verificaSenha } from "./auth";
import type { Vendedor, SessaoVendedor, Condominio, LeadVendedor, AvisoVendedor } from "./types";

export { hashSenha, verificaSenha };

// ---------- Constantes da comissão ----------
// O vendedor ganha 50% de cada mensalidade PAGA nos primeiros 24 meses.
// Oferta atual (desde 10/12/2026): 3 meses grátis (R$ 0), depois R$ 97/mês.
// A promo antiga (R$ 9,90/mês nos 3 primeiros meses) não é mais oferecida,
// mas os condomínios que já estão nela continuam pagando R$ 9,90 — e a
// comissão deles continua sendo 50% de R$ 9,90 até migrarem.
export const COMISSAO_TAXA = 0.5;
export const COMISSAO_MESES = 24;
export const COMISSAO_MESES_PROMO = 3;
export const PLANO_TRIAL_ID = "889f5af67d7c4e81b21f435b2b835e48";
export const PLANO_PROMOCIONAL_ID = "b6d59f07efcd4142b013b9d2f7519261";
export const PLANO_MENSAL_ID = "c70e5c528b6f4bad8b11a517cdeca831";
// Preço por volume (14/12/2026, administradoras/síndicos profissionais,
// todos com trial de 90 dias): 5–9 condomínios R$ 49, 10–19 R$ 39, 20+ R$ 29.
export const PLANO_VOLUME5_ID = "881ce9a691204b5fae8dcf3235a0c695";
export const PLANO_VOLUME10_ID = "1eed3555fec0424080cc36239e765bc6";
export const PLANO_VOLUME20_ID = "4d018ef81c3249f798a91b1be3a09ac4";
export const PRECO_TRIAL = 0;
export const PRECO_PROMOCIONAL = 9.9;
export const PRECO_MENSAL = 97;
export const PRECO_VOLUME5 = 49;
export const PRECO_VOLUME10 = 39;
export const PRECO_VOLUME20 = 29;

// Valor mensal de cada plano conhecido do Mercado Pago (depois do trial,
// quando houver). Usado pelo webhook para gravar o valor real assinado no
// condomínio e pela comissão para projetar sobre o valor certo.
export const PLANO_VALORES_MENSAIS: Record<string, number> = {
  [PLANO_TRIAL_ID]: PRECO_MENSAL,
  [PLANO_MENSAL_ID]: PRECO_MENSAL,
  [PLANO_PROMOCIONAL_ID]: PRECO_PROMOCIONAL,
  [PLANO_VOLUME5_ID]: PRECO_VOLUME5,
  [PLANO_VOLUME10_ID]: PRECO_VOLUME10,
  [PLANO_VOLUME20_ID]: PRECO_VOLUME20,
};

// Planos com 3 meses grátis (trial de 90 dias no MP): meses 1–3 a R$ 0.
const PLANOS_COM_TRIAL = new Set([
  PLANO_TRIAL_ID,
  PLANO_VOLUME5_ID,
  PLANO_VOLUME10_ID,
  PLANO_VOLUME20_ID,
]);

// Escolha do condomínio a ativar no webhook do Mercado Pago quando o
// pagador tem vários condomínios (preço por volume: administradora assina
// vários com o mesmo e-mail). Candidatos já ordenados do mais antigo para
// o mais novo. Ordem: (1) já vinculado a este preapproval (renotificação);
// (2) mais antigo sem assinatura ativa e sem preapproval vinculado;
// (3) mais antigo com assinatura cancelada (reassinatura). Se todos já
// tiverem assinatura ativa, devolve null — o webhook não ativa nada, para
// nunca duplicar assinatura no mesmo condomínio em silêncio.
export function escolherCondominioParaAtivacao(
  candidatos: Condominio[],
  preapprovalId: string,
): Condominio | null {
  return (
    candidatos.find((c) => c.assinaturaPreapprovalId === preapprovalId) ||
    candidatos.find((c) => c.assinaturaStatus !== "ativa" && !c.assinaturaPreapprovalId) ||
    candidatos.find((c) => c.assinaturaStatus === "cancelada") ||
    null
  );
}

const COOKIE_VENDEDOR = "condofree-vendedor-token";
const ARQUIVO_VENDEDORES = "db/vendedores.json";
const ARQUIVO_SESSOES = "db/sessoes-vendedores.json";

// ---------- Contas de vendedor ----------

export async function listarVendedores(): Promise<Vendedor[]> {
  return readJSON<Vendedor[]>(ARQUIVO_VENDEDORES, []);
}

export async function salvarVendedores(lista: Vendedor[]): Promise<void> {
  await writeJSON(ARQUIVO_VENDEDORES, lista);
}

export async function buscarVendedorPorId(id: string): Promise<Vendedor | null> {
  const lista = await listarVendedores();
  return lista.find((v) => v.id === id) || null;
}

export async function buscarVendedorPorEmail(email: string): Promise<Vendedor | null> {
  const lista = await listarVendedores();
  return lista.find((v) => v.email.toLowerCase() === email.toLowerCase()) || null;
}

export async function buscarVendedorPorCodigo(codigo: string): Promise<Vendedor | null> {
  const lista = await listarVendedores();
  const c = String(codigo || "").trim().toUpperCase();
  if (!c) return null;
  return lista.find((v) => v.codigo.toUpperCase() === c && v.ativo) || null;
}

function gerarCodigo(): string {
  const letras = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let c = "";
  for (let i = 0; i < 6; i++) c += letras[Math.floor(Math.random() * letras.length)];
  return c;
}

export async function criarVendedor(nome: string, email: string, senha: string): Promise<Vendedor> {
  const lista = await listarVendedores();
  if (lista.some((v) => v.email.toLowerCase() === email.toLowerCase())) {
    throw new Error("Já existe um vendedor com esse e-mail.");
  }
  let codigo = gerarCodigo();
  while (lista.some((v) => v.codigo === codigo)) codigo = gerarCodigo();
  const vendedor: Vendedor = {
    id: `ven_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    nome: nome.trim(),
    email: email.trim().toLowerCase(),
    senhaHash: hashSenha(senha),
    codigo,
    criadoEm: hojeISO(),
    ativo: true,
  };
  lista.push(vendedor);
  await salvarVendedores(lista);
  return vendedor;
}

// ---------- Sessão do vendedor (cookie separado da sessão de síndico/morador) ----------

export async function criarSessaoVendedor(vendedorId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString("hex");
  const sessoes = await readJSON<SessaoVendedor[]>(ARQUIVO_SESSOES, []);
  const expira = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  sessoes.push({ token, vendedorId, expiraEm: expira });
  await writeJSON(ARQUIVO_SESSOES, sessoes);
  return token;
}

export async function vendedorDaSessao(): Promise<Vendedor | null> {
  const token = cookies().get(COOKIE_VENDEDOR)?.value;
  if (!token) return null;
  const sessoes = await readJSON<SessaoVendedor[]>(ARQUIVO_SESSOES, []);
  const sessao = sessoes.find((s) => s.token === token);
  if (!sessao || new Date(sessao.expiraEm) < new Date()) return null;
  const vendedor = await buscarVendedorPorId(sessao.vendedorId);
  return vendedor && vendedor.ativo ? vendedor : null;
}

export async function encerrarSessaoVendedor(): Promise<void> {
  const token = cookies().get(COOKIE_VENDEDOR)?.value;
  if (token) {
    const sessoes = await readJSON<SessaoVendedor[]>(ARQUIVO_SESSOES, []);
    await writeJSON(
      ARQUIVO_SESSOES,
      sessoes.filter((s) => s.token !== token),
    );
  }
  cookies().set(COOKIE_VENDEDOR, "", { maxAge: 0, path: "/" });
}

export function definirCookieSessaoVendedor(token: string) {
  cookies().set(COOKIE_VENDEDOR, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 30 * 24 * 60 * 60,
  });
}

// ---------- Comissões ----------

// Valor da mensalidade do condomínio no mês m (1-based) a partir do início
// da assinatura, para os meses JÁ DECORRIDOS (ganho): se o condomínio está
// no plano promocional agora, os meses decorridos foram promocionais.
export function valorMensalidadeNoMes(condominio: Condominio, mes: number): number {
  const planoId = condominio.assinaturaPlanoId || "";
  // Condomínio preso na promo antiga: todos os meses foram a R$ 9,90.
  if (planoId === PLANO_PROMOCIONAL_ID) return PRECO_PROMOCIONAL;
  // Planos com 3 meses grátis (trial R$ 97 e volumes R$ 49/39/29):
  // meses 1-3 a R$ 0, depois o valor do plano assinado.
  if (PLANOS_COM_TRIAL.has(planoId)) {
    return mes <= COMISSAO_MESES_PROMO ? PRECO_TRIAL : PLANO_VALORES_MENSAIS[planoId];
  }
  // Plano mensal direto: R$ 97 desde o mês 1 (já usou o trial ou assinou direto).
  if (planoId === PLANO_MENSAL_ID) return PRECO_MENSAL;
  // Plano desconhecido mas com valor gravado pelo webhook: usa o valor real
  // (com os 3 meses grátis do padrão atual).
  if (condominio.assinaturaValorMensal) {
    return mes <= COMISSAO_MESES_PROMO ? PRECO_TRIAL : condominio.assinaturaValorMensal;
  }
  if (mes <= COMISSAO_MESES_PROMO) return PRECO_PROMOCIONAL;
  return PRECO_MENSAL;
}

// Valor da mensalidade no mês m para a PROJEÇÃO (meses futuros e total
// cheio). Sem condomínio, o caminho padrão é o trial — 3 meses grátis
// (R$ 0) e R$ 97 depois, o que dá R$ 1.018,50 de comissão por condomínio
// nos 24 meses (21 × R$ 48,50). Com condomínio em plano de volume, projeta
// sobre o valor do plano dele (R$ 49/39/29), não R$ 97.
export function valorMensalidadeProjetado(mes: number, condominio?: Condominio): number {
  if (mes <= COMISSAO_MESES_PROMO) return PRECO_TRIAL;
  if (condominio) {
    // Só desvia do padrão R$ 97 para plano de volume (ou valor de volume
    // gravado): promo antiga e demais casos mantêm a projeção histórica.
    const planoId = condominio.assinaturaPlanoId || "";
    if (planoId === PLANO_VOLUME5_ID || planoId === PLANO_VOLUME10_ID || planoId === PLANO_VOLUME20_ID) {
      return PLANO_VALORES_MENSAIS[planoId];
    }
    if (
      condominio.assinaturaValorMensal &&
      condominio.assinaturaValorMensal !== PRECO_MENSAL &&
      condominio.assinaturaValorMensal !== PRECO_PROMOCIONAL
    ) {
      return condominio.assinaturaValorMensal;
    }
  }
  return PRECO_MENSAL;
}

function mesesDecorridos(inicioISO: string, agora: Date): number {
  const inicio = new Date(inicioISO);
  if (isNaN(inicio.getTime()) || inicio > agora) return 0;
  let meses =
    (agora.getFullYear() - inicio.getFullYear()) * 12 + (agora.getMonth() - inicio.getMonth());
  // Só conta o mês quando o dia do mês já passou.
  if (agora.getDate() < inicio.getDate()) meses -= 1;
  return Math.max(0, Math.min(COMISSAO_MESES, meses));
}

export interface ComissaoCondominio {
  condominioId: string;
  nome: string;
  criadoEm: string;
  assinaturaInicio: string | null;
  status: Condominio["assinaturaStatus"];
  planoId: string | null;
  comissaoMensalAtual: number;
  mesesDecorridos: number;
  mesesRestantes: number;
  ganho: number; // comissão dos meses já decorridos (assinatura ativa)
  aReceber: number; // comissão dos meses restantes (só conta se a assinatura está ativa)
  total: number; // ganho + aReceber
  projecaoTotal: number; // valor cheio dos 24 meses (R$ 1.018,50 se completar)
}

export interface ResumoComissoes {
  condominios: ComissaoCondominio[];
  totalCondominios: number;
  condominiosAtivos: number;
  totalGanho: number;
  totalAReceber: number;
  totalGeral: number;
  parcelasAReceber: number; // quantas mensalidades de comissão faltam receber
}

export function calcularComissoes(condominios: Condominio[]): ResumoComissoes {
  const agora = new Date();
  const lista: ComissaoCondominio[] = condominios.map((c) => {
    const inicio = c.assinaturaInicio || c.criadoEm;
    const decorridos = c.assinaturaStatus === "trial" ? 0 : mesesDecorridos(inicio, agora);
    const restantes =
      c.assinaturaStatus === "ativa" ? Math.max(0, COMISSAO_MESES - decorridos) : 0;
    let ganho = 0;
    for (let m = 1; m <= decorridos; m++) {
      ganho += valorMensalidadeNoMes(c, m) * COMISSAO_TAXA;
    }
    let aReceber = 0;
    for (let m = decorridos + 1; m <= COMISSAO_MESES; m++) {
      aReceber += valorMensalidadeProjetado(m, c) * COMISSAO_TAXA;
    }
    if (c.assinaturaStatus !== "ativa") aReceber = 0;
    let projecao = 0;
    for (let m = 1; m <= COMISSAO_MESES; m++) {
      projecao += valorMensalidadeProjetado(m, c) * COMISSAO_TAXA;
    }
    const comissaoMensalAtual =
      c.assinaturaStatus === "trial"
        ? 0
        : valorMensalidadeNoMes(c, Math.max(1, decorridos)) * COMISSAO_TAXA;
    return {
      condominioId: c.id,
      nome: c.nome,
      criadoEm: c.criadoEm,
      assinaturaInicio: c.assinaturaInicio || null,
      status: c.assinaturaStatus,
      planoId: c.assinaturaPlanoId || null,
      comissaoMensalAtual,
      mesesDecorridos: decorridos,
      mesesRestantes: restantes,
      ganho: Math.round(ganho * 100) / 100,
      aReceber: Math.round(aReceber * 100) / 100,
      total: Math.round((ganho + aReceber) * 100) / 100,
      projecaoTotal: Math.round(projecao * 100) / 100,
    };
  });
  const totalGanho = lista.reduce((s, x) => s + x.ganho, 0);
  const totalAReceber = lista.reduce((s, x) => s + x.aReceber, 0);
  const parcelasAReceber = lista.reduce((s, x) => s + x.mesesRestantes, 0);
  return {
    condominios: lista,
    totalCondominios: lista.length,
    condominiosAtivos: lista.filter((x) => x.status === "ativa").length,
    totalGanho: Math.round(totalGanho * 100) / 100,
    totalAReceber: Math.round(totalAReceber * 100) / 100,
    totalGeral: Math.round((totalGanho + totalAReceber) * 100) / 100,
    parcelasAReceber,
  };
}

// ---------- Extrato mês a mês ----------

export interface LinhaExtrato {
  mes: number; // 1..24 a partir do início da assinatura
  mesRotulo: string; // "ago/26"
  condominioId: string;
  condominioNome: string;
  valor: number; // comissão do mês
  status: "ganho" | "a_receber" | "pendente"; // ganho = mês decorrido e ativo; a_receber = futuro e ativo; pendente = trial (ainda sem pagamento)
}

function rotuloMes(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const meses = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  return `${meses[d.getMonth()]}/${String(d.getFullYear()).slice(2)}`;
}

function somarMeses(iso: string, n: number): string {
  const d = new Date(iso);
  d.setMonth(d.getMonth() + n);
  return d.toISOString();
}

export function gerarExtrato(condominios: Condominio[]): LinhaExtrato[] {
  const agora = new Date();
  const linhas: (LinhaExtrato & { dataISO: string })[] = [];
  for (const c of condominios) {
    const inicio = c.assinaturaInicio || c.criadoEm;
    const decorridos = c.assinaturaStatus === "trial" ? 0 : mesesDecorridos(inicio, agora);
    for (let m = 1; m <= COMISSAO_MESES; m++) {
      const status: LinhaExtrato["status"] =
        c.assinaturaStatus === "trial"
          ? "pendente"
          : m <= decorridos
            ? "ganho"
            : "a_receber";
      const valor =
        c.assinaturaStatus === "trial"
          ? valorMensalidadeProjetado(m, c) * COMISSAO_TAXA
          : m <= decorridos
            ? valorMensalidadeNoMes(c, m) * COMISSAO_TAXA
            : valorMensalidadeProjetado(m, c) * COMISSAO_TAXA;
      const dataISO = somarMeses(inicio, m - 1);
      linhas.push({
        mes: m,
        mesRotulo: rotuloMes(dataISO),
        condominioId: c.id,
        condominioNome: c.nome,
        valor: Math.round(valor * 100) / 100,
        status,
        dataISO,
      });
    }
  }
  // Mais recentes primeiro (pela data do mês, não pelo rótulo).
  linhas.sort((a, b) => b.dataISO.localeCompare(a.dataISO) || a.condominioNome.localeCompare(b.condominioNome));
  return linhas.map(({ dataISO: _, ...resto }) => resto);
}

// ---------- Funil de prospecção (leads) ----------

const ARQUIVO_LEADS = "db/leads-vendedores.json";
export const STATUS_LEAD: { id: "novo" | "contatado" | "interessado" | "fechado" | "perdido"; rotulo: string }[] = [
  { id: "novo", rotulo: "A abordar" },
  { id: "contatado", rotulo: "Contatado" },
  { id: "interessado", rotulo: "Interessado" },
  { id: "fechado", rotulo: "Fechado" },
  { id: "perdido", rotulo: "Perdido" },
];

export async function listarLeads(vendedorId?: string): Promise<LeadVendedor[]> {
  const todos = await readJSON<LeadVendedor[]>(ARQUIVO_LEADS, []);
  const lista = vendedorId ? todos.filter((l) => l.vendedorId === vendedorId) : todos;
  lista.sort((a, b) => b.atualizadoEm.localeCompare(a.atualizadoEm));
  return lista;
}

export async function salvarLeads(lista: LeadVendedor[]): Promise<void> {
  await writeJSON(ARQUIVO_LEADS, lista);
}

export async function criarLead(
  vendedorId: string,
  dados: { nomeCondominio: string; contato?: string; telefone?: string; cidade?: string; observacao?: string },
): Promise<LeadVendedor> {
  const todos = await readJSON<LeadVendedor[]>(ARQUIVO_LEADS, []);
  const agora = hojeISO();
  const lead: LeadVendedor = {
    id: `lead_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    vendedorId,
    nomeCondominio: dados.nomeCondominio.trim(),
    contato: dados.contato?.trim() || null,
    telefone: dados.telefone?.trim() || null,
    cidade: dados.cidade?.trim() || null,
    status: "novo",
    observacao: dados.observacao?.trim() || null,
    criadoEm: agora,
    atualizadoEm: agora,
  };
  todos.push(lead);
  await writeJSON(ARQUIVO_LEADS, todos);
  return lead;
}

// ---------- Avisos do vendedor ----------

const ARQUIVO_AVISOS = "db/avisos-vendedores.json";

export async function listarAvisos(vendedorId: string): Promise<AvisoVendedor[]> {
  const todos = await readJSON<AvisoVendedor[]>(ARQUIVO_AVISOS, []);
  const lista = todos.filter((a) => a.vendedorId === vendedorId);
  lista.sort((a, b) => b.criadoEm.localeCompare(a.criadoEm));
  return lista;
}

export async function criarAviso(
  vendedorId: string,
  tipo: "novo_condominio" | "assinatura_ativa",
  titulo: string,
  detalhe?: string,
): Promise<void> {
  const todos = await readJSON<AvisoVendedor[]>(ARQUIVO_AVISOS, []);
  todos.push({
    id: `av_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    vendedorId,
    tipo,
    titulo,
    detalhe: detalhe || null,
    lido: false,
    criadoEm: hojeISO(),
  });
  // Mantém só os 100 mais recentes por vendedor.
  const porVendedor = todos.filter((a) => a.vendedorId === vendedorId);
  if (porVendedor.length > 100) {
    const manter = new Set(porVendedor.slice(-100).map((a) => a.id));
    await writeJSON(
      ARQUIVO_AVISOS,
      todos.filter((a) => a.vendedorId !== vendedorId || manter.has(a.id)),
    );
    return;
  }
  await writeJSON(ARQUIVO_AVISOS, todos);
}

export async function marcarAvisosLidos(vendedorId: string): Promise<void> {
  const todos = await readJSON<AvisoVendedor[]>(ARQUIVO_AVISOS, []);
  let mudou = false;
  for (const a of todos) {
    if (a.vendedorId === vendedorId && !a.lido) {
      a.lido = true;
      mudou = true;
    }
  }
  if (mudou) await writeJSON(ARQUIVO_AVISOS, todos);
}
