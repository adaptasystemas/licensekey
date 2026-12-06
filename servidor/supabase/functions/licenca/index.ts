// Função "licenca": servidor de licenças mensais dos sistemas (roda no projeto Supabase CENTRAL do fornecedor).
// Segredos (supabase secrets set / painel Edge Functions > Secrets):
//   LIC_ADMIN_EMAILS   = e-mail(s) que podem usar o painel do fornecedor, separados por vírgula
//   MP_ACCESS_TOKEN    = Access Token de PRODUÇÃO do Mercado Pago do fornecedor (só para gerar a cobrança Pix da mensalidade)
//   MP_PAYER_EMAIL     = (opcional) e-mail usado quando a loja não tem e-mail cadastrado
// SUPABASE_URL, SUPABASE_ANON_KEY e SUPABASE_SERVICE_ROLE_KEY já existem no Supabase.
// Publique com Verify JWT DESLIGADO (as lojas e o Mercado Pago chamam sem login). As ações do painel conferem o login sozinhas.
// A resposta de "check" vem ASSINADA (ECDSA P-256): o app confere com a chave pública e não aceita resposta forjada.
// Desde a 1.6.0 o token também leva o nome do plano ("plano") e, se o plano restringe, os recursos liberados ("rec").
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

let FN = "licenca"; // endereço real desta função (o Supabase às vezes cria com outro nome, ex.: dynamic-processor); lido da URL de cada chamada
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), { status, headers: { ...cors, "Content-Type": "application/json" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const enc = new TextEncoder();
const MP = "https://api.mercadopago.com";

// ---------- utilidades ----------
const b64u = (b: ArrayBuffer | Uint8Array) => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = ""; for (const x of u) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const b64d = (t: string) => {
  const s = atob(t.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((t.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (t: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(t)));
const normChave = (k: unknown) => String(k || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

// ---------- CNPJ (numérico e alfanumérico, desde 07/2026) ----------
// Guardado sempre como TEXTO de 14 caracteres, maiúsculo, sem pontuação. Os 2 últimos (dígitos verificadores) são sempre números.
const cnpjLimpo = (v: unknown) => String(v || "").toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 14);
function cnpjDv(base: string): string { // letras valem (código ASCII − 48): A=17, B=18…
  const pesos = base.length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const s = [...base].reduce((t, ch, i) => t + (ch.charCodeAt(0) - 48) * pesos[i], 0), r = s % 11;
  return String(r < 2 ? 0 : 11 - r);
}
const cnpjValido = (c: string) => /^[0-9A-Z]{12}[0-9]{2}$/.test(c) && !/^0+$/.test(c) && c[12] === cnpjDv(c.slice(0, 12)) && c[13] === cnpjDv(c.slice(0, 13));
const soNum = (v: unknown) => String(v ?? "").replace(/\D/g, "");
const txt = (v: unknown) => { const s = String(v ?? "").trim(); return s && s !== "null" ? s : ""; };
const norm = (o: Record<string, string>) => ({ razao: txt(o.razao), fantasia: txt(o.fantasia), situacao: txt(o.situacao), fone: soNum(o.fone).slice(0, 11), email: txt(o.email).toLowerCase(), cidade: txt(o.cidade), uf: txt(o.uf) });
async function getJson(url: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(7000), headers: { Accept: "application/json", "User-Agent": "AdaptaSys-Licencas" } });
  if (r.status === 404) return { nao_achou: true };
  if (!r.ok) throw new Error("HTTP " + r.status);
  return await r.json();
}
const FONTES: Record<string, (c: string) => Promise<ReturnType<typeof norm> | { nao_achou: true }>> = {
  async brasilapi(c) {
    const j = await getJson("https://brasilapi.com.br/api/cnpj/v1/" + c); if (j.nao_achou) return j;
    return norm({ razao: j.razao_social, fantasia: j.nome_fantasia, situacao: j.descricao_situacao_cadastral, fone: j.ddd_telefone_1, email: j.email, cidade: j.municipio, uf: j.uf });
  },
  async cnpjws(c) {
    const j = await getJson("https://publica.cnpj.ws/cnpj/" + c); if (j.nao_achou) return j;
    const e = j.estabelecimento || {};
    return norm({ razao: j.razao_social, fantasia: e.nome_fantasia, situacao: e.situacao_cadastral, fone: (e.ddd1 || "") + (e.telefone1 || ""), email: e.email, cidade: e.cidade?.nome, uf: e.estado?.sigla });
  },
};
// Consulta pública (grátis). CNPJ com letras: o CNPJ.ws aceita; a outra fonte pode não aceitar, então vai por último.
async function buscarCnpj(c: string) {
  const ordem = /[A-Z]/.test(c) ? ["cnpjws", "brasilapi"] : ["brasilapi", "cnpjws"];
  let naoAchou = 0, falhou = 0;
  for (const nome of ordem) {
    try { const r = await FONTES[nome](c); if ("nao_achou" in r) { naoAchou++; continue; } return { ok: true as const, fonte: nome, ...r }; }
    catch (_) { falhou++; }
  }
  return naoAchou && !falhou
    ? { ok: false as const, erro: "CNPJ não encontrado nas bases públicas. Empresa muito nova? Preencha à mão." }
    : { ok: false as const, erro: "Não consegui consultar agora (limite de consultas ou serviço fora do ar). Tente de novo em 1 minuto ou preencha à mão." };
}
const fmtChave = (k: string) => k.match(/.{1,5}/g)!.join("-");
function novaChave() {
  const al = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sem 0/O/1/I para não confundir na digitação
  const r = crypto.getRandomValues(new Uint8Array(20));
  return fmtChave([...r].map((x) => al[x % al.length]).join(""));
}
const todayBrt = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
const addDays = (ymd: string, n: number) => { const d = new Date(ymd + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const diffDays = (a: string, b: string) => Math.round((new Date(a + "T12:00:00Z").getTime() - new Date(b + "T12:00:00Z").getTime()) / 864e5);
function addMonths(ymd: string, n: number) {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = m - 1 + n, ny = y + Math.floor(t / 12), nm = ((t % 12) + 12) % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${ny}-${String(nm + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}
const maxYmd = (a: string, b: string) => (a > b ? a : b);
function brt(d: Date) {
  const x = new Date(d.getTime() - 3 * 3600 * 1000), p = (n: number, l = 2) => String(n).padStart(l, "0");
  return `${x.getUTCFullYear()}-${p(x.getUTCMonth() + 1)}-${p(x.getUTCDate())}T${p(x.getUTCHours())}:${p(x.getUTCMinutes())}:${p(x.getUTCSeconds())}.000-03:00`;
}
async function ev(cliente_id: string | null, tipo: string, detalhe: unknown = {}) {
  try { await db.from("lic_eventos").insert({ cliente_id, tipo, detalhe }); } catch (_) { /* histórico é só informativo */ }
}

// ---------- assinatura ----------
type KeyPair = { priv: CryptoKey; pubJwk: JsonWebKey };
let kp: KeyPair | null = null;
async function keys(criar = false): Promise<KeyPair | null> {
  if (kp) return kp;
  const { data } = await db.from("lic_segredos").select("chave,valor").in("chave", ["priv_pkcs8", "pub_jwk"]);
  const m: Record<string, string> = {}; for (const r of data || []) m[r.chave] = r.valor;
  if (!m.priv_pkcs8 || !m.pub_jwk) {
    if (!criar) return null;
    const g = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    m.priv_pkcs8 = b64u(await crypto.subtle.exportKey("pkcs8", g.privateKey));
    m.pub_jwk = JSON.stringify(await crypto.subtle.exportKey("jwk", g.publicKey));
    // "ignore duplicates": se duas chamadas correrem juntas, vale a primeira gravada
    await db.from("lic_segredos").upsert([{ chave: "priv_pkcs8", valor: m.priv_pkcs8 }, { chave: "pub_jwk", valor: m.pub_jwk }], { onConflict: "chave", ignoreDuplicates: true });
    const { data: d2 } = await db.from("lic_segredos").select("chave,valor").in("chave", ["priv_pkcs8", "pub_jwk"]);
    for (const r of d2 || []) m[r.chave] = r.valor;
  }
  const priv = await crypto.subtle.importKey("pkcs8", b64d(m.priv_pkcs8), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  kp = { priv, pubJwk: JSON.parse(m.pub_jwk) };
  return kp;
}
async function assinar(payload: Record<string, unknown>) {
  const k = await keys(true);
  const p1 = b64u(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, k!.priv, enc.encode(p1));
  return p1 + "." + b64u(sig);
}

// ---------- recursos liberados por plano ----------
// Catálogo FIXO: as chaves nunca mudam (o app da loja testa LIC.tem('fiscal')). O painel tem a mesma lista.
// No plano, recursos = NULL quer dizer "sem restrição" (tudo liberado, como sempre foi); lista vazia = nenhum recurso opcional.
const RECURSOS: Record<string, string> = {
  gestao: "Sistema de gestão", pdv: "PDV (frente de caixa)", parcelas: "Recebimento de parcelas",
  catalogo: "Catálogo online de produtos", fiscal: "Emissão fiscal (nota fiscal)", app_online: "App online (Gestão + PDV)",
};
// null = sem restrição; lista = só as chaves conhecidas, sem repetir, na ordem do catálogo; undefined = formato inválido
function recursosLimpos(v: unknown): string[] | null | undefined {
  if (v === null) return null;
  if (!Array.isArray(v)) return undefined;
  const pedidos = new Set(v.map((x) => String(x ?? "").trim().toLowerCase()));
  return Object.keys(RECURSOS).filter((k) => pedidos.has(k));
}

// ---------- estado da licença ----------
type Plano = { id: string; nome: string; preco_centavos: number; dias_teste: number; dias_carencia: number; off_dias: number; descricao?: string | null; recursos?: string[] | null } | null;
type Cli = Record<string, any>;
function estado(c: Cli, pl: Plano, hoje = todayBrt()) {
  const car = pl?.dias_carencia ?? 5, off = pl?.off_dias ?? 10;
  const ate: string = c.vence_em && c.teste_ate ? maxYmd(c.vence_em, c.teste_ate) : (c.vence_em || c.teste_ate || addDays(c.inicio || hoje, pl?.dias_teste ?? 14));
  const carAte = addDays(ate, car);
  let st: string;
  if (c.situacao === "isenta") st = "isenta";
  else if (c.situacao === "bloqueada") st = "bloqueada";
  else if (hoje <= ate) st = c.vence_em && c.vence_em >= hoje ? "ativa" : "teste";
  else if (hoje <= carAte) st = "carencia";
  else st = "vencida";
  return { st, ate, car: carAte, dias: diffDays(ate, hoje), off };
}
async function planoDe(c: Cli): Promise<Plano> {
  if (!c.plan_id) { const { data } = await db.from("lic_plans").select("*").eq("ativo", true).order("created_at").limit(1); return (data?.[0] as Plano) || null; }
  const { data } = await db.from("lic_plans").select("*").eq("id", c.plan_id).maybeSingle();
  return (data as Plano) || null;
}
async function emitirToken(c: Cli, pl: Plano) {
  const e = estado(c, pl);
  // campos novos (1.6.0) só são acrescentados: quem não os conhece continua verificando e lendo o token como antes.
  // "rec" só vai quando o plano restringe; sem "rec" = sem restrição (todos os recursos liberados).
  const rec = Array.isArray(pl?.recursos) ? recursosLimpos(pl!.recursos) : null;
  return await assinar({
    v: 1, kid: (await sha(normChave(c.chave))).slice(0, 16), st: e.st, ate: e.ate, car: e.car, off: e.off,
    loja: c.nome, preco: pl?.preco_centavos ?? 0, iat: Math.floor(Date.now() / 1000),
    ...(pl?.nome ? { plano: pl.nome } : {}), ...(rec ? { rec } : {}),
  });
}

// ---------- cobrança mensal (Mercado Pago, Pix) ----------
async function mp(path: string, init: RequestInit = {}) {
  const t = Deno.env.get("MP_ACCESS_TOKEN");
  if (!t) throw new Error("MP_ACCESS_TOKEN não configurado na função.");
  return await fetch(MP + path, {
    ...init, signal: AbortSignal.timeout(25000),
    headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json", ...(init.headers || {}) },
  });
}
// Fim do período que a loja já tem (pago ou teste, o que for maior) — base para somar o próximo mês
const fimPeriodo = (c: Cli, hoje = todayBrt()) => maxYmd(c.vence_em && c.teste_ate ? maxYmd(c.vence_em, c.teste_ate) : (c.vence_em || c.teste_ate || hoje), hoje);
// Cancela aqui E no Mercado Pago, para o Pix antigo não poder mais ser pago.
// (Se mesmo assim alguém pagar um Pix já cancelado, syncFatura reconhece e renova do mesmo jeito.)
async function cancelarFatura(f: Cli) {
  const { data } = await db.from("lic_faturas").update({ status: "cancelada" }).eq("id", f.id).eq("status", "pendente").select("id");
  if (data?.length && f.mp_payment_id) {
    try { await fetch(MP + "/v1/payments/" + encodeURIComponent(f.mp_payment_id), { method: "PUT", signal: AbortSignal.timeout(6000), headers: { Authorization: `Bearer ${Deno.env.get("MP_ACCESS_TOKEN") || ""}`, "Content-Type": "application/json" }, body: JSON.stringify({ status: "cancelled" }) }); }
    catch (_) { /* se não der para cancelar lá, o pagamento tardio ainda é aceito */ }
  }
}
const faturaPub = (f: Cli) => ({
  id: f.id, ref: f.ref, valor_centavos: f.valor_centavos, venc: f.venc, status: f.status,
  qr_code: f.qr_code, qr_base64: f.qr_base64, expira_em: f.expira_em, paga_em: f.paga_em,
});
// Garante UMA cobrança pendente e válida; reaproveita a que já existe.
async function garantirFatura(c: Cli, pl: Plano): Promise<{ ok: true; fatura: Cli } | { ok: false; erro: string }> {
  const preco = pl?.preco_centavos ?? 0;
  if (preco <= 0) return { ok: false, erro: "O plano desta loja não tem valor de mensalidade." };
  const { data: abertas } = await db.from("lic_faturas").select("*").eq("cliente_id", c.id).eq("status", "pendente").order("created_at", { ascending: false });
  const ok = (abertas || []).find((f) => f.qr_code && f.expira_em && new Date(f.expira_em).getTime() > Date.now() + 36 * 3600 * 1000 && f.valor_centavos === preco);
  if (ok) return { ok: true, fatura: ok };
  if (!Deno.env.get("MP_ACCESS_TOKEN")) return { ok: false, erro: "Mercado Pago não configurado no servidor de licenças (falta MP_ACCESS_TOKEN)." };
  for (const f of abertas || []) await cancelarFatura(f);
  const base = fimPeriodo(c), novo = addMonths(base, 1), ref = novo.slice(0, 7);
  const id = crypto.randomUUID(), expira = new Date(Date.now() + 7 * 864e5);
  const { error: e1 } = await db.from("lic_faturas").insert({ id, cliente_id: c.id, ref, valor_centavos: preco, status: "pendente", venc: base, expira_em: expira.toISOString() });
  if (e1) return { ok: false, erro: /duplicate|unique/i.test(e1.message) ? `Já existe uma cobrança paga para ${ref}. Use "Dar cortesia" se quiser estender o prazo.` : "Não foi possível criar a cobrança: " + e1.message };
  const email = String(c.email || "").includes("@") ? c.email : (Deno.env.get("MP_PAYER_EMAIL") || "licencas@example.com");
  const body = {
    transaction_amount: Math.round(preco) / 100, description: `Mensalidade ${String(pl?.nome || "")} - ${c.nome}`.slice(0, 80),
    payment_method_id: "pix", payer: { email, first_name: String(c.nome || "Cliente").split(" ")[0].slice(0, 40) },
    date_of_expiration: brt(expira), notification_url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/${FN}?hook=1`, external_reference: "lic:" + id,
  };
  let p: any = {}, r: Response;
  try { r = await mp("/v1/payments", { method: "POST", headers: { "X-Idempotency-Key": id }, body: JSON.stringify(body) }); p = await r.json().catch(() => ({})); }
  catch (e) { await db.from("lic_faturas").delete().eq("id", id); return { ok: false, erro: "Mercado Pago não respondeu. Tente de novo." }; }
  const td = p?.point_of_interaction?.transaction_data || {};
  if (!r.ok || !p?.id || !td.qr_code) {
    await db.from("lic_faturas").delete().eq("id", id);
    return { ok: false, erro: "O Mercado Pago recusou: " + (p?.message || p?.cause?.[0]?.description || ("HTTP " + r.status)) };
  }
  const { data: f } = await db.from("lic_faturas").update({ mp_payment_id: String(p.id), qr_code: td.qr_code, qr_base64: td.qr_code_base64 || null }).eq("id", id).select("*").single();
  await ev(c.id, "fatura_criada", { id, ref, valor_centavos: preco });
  return { ok: true, fatura: f };
}
// Marca como paga UMA vez e renova a licença (um mês a partir do fim do período atual ou de hoje, o que for maior).
// Aceita também cobrança "cancelada": o Pix pode ter sido pago depois de trocado/cancelado aqui — o dinheiro entrou, a loja renova.
async function marcarPaga(f: Cli, forma: string, pagaEm?: string) {
  const { data: c } = await db.from("lic_clientes").select("*").eq("id", f.cliente_id).single();
  if (!c) return false;
  const novo = addMonths(fimPeriodo(c), 1), tardio = f.status === "cancelada";
  // as outras cobranças em aberto desta loja perdem o sentido (já pagou)
  const { data: outras } = await db.from("lic_faturas").select("*").eq("cliente_id", c.id).eq("status", "pendente").neq("id", f.id);
  for (const o of outras || []) await cancelarFatura(o);
  const base = { status: "paga", paga_em: pagaEm || new Date().toISOString(), forma };
  // grava o mês que de fato passou a cobrir; se isso esbarrar em outra cobrança, grava sem mudar o mês
  let r = await db.from("lic_faturas").update({ ...base, ref: novo.slice(0, 7) }).eq("id", f.id).in("status", ["pendente", "cancelada"]).select("id");
  if (r.error) r = await db.from("lic_faturas").update(base).eq("id", f.id).in("status", ["pendente", "cancelada"]).select("id");
  if (r.error) { await ev(c.id, "erro_pagamento", { fatura: f.id, mp: f.mp_payment_id, erro: r.error.message, valor_centavos: f.valor_centavos }); return false; }
  if (!r.data?.length) return false; // outro aviso já tratou
  await db.from("lic_clientes").update({ vence_em: novo }).eq("id", c.id);
  await ev(c.id, "paga", { fatura: f.id, ref: novo.slice(0, 7), forma, vence_em: novo, valor_centavos: f.valor_centavos, ...(tardio ? { tardio: true } : {}) });
  return true;
}
async function syncFatura(f: Cli) {
  if (f.status === "paga" || !f.mp_payment_id) return f;
  try {
    const r = await mp("/v1/payments/" + encodeURIComponent(f.mp_payment_id));
    if (!r.ok) return f;
    const p = await r.json();
    if (String(p.external_reference || "") !== "lic:" + f.id) return f;
    if (String(p.status) === "approved" && Math.abs(Number(p.transaction_amount || 0) * 100 - f.valor_centavos) < 1) {
      await marcarPaga(f, "pix mp", p.date_approved || undefined);
    } else if (String(p.status) === "cancelled" || String(p.status) === "rejected") {
      await db.from("lic_faturas").update({ status: "cancelada" }).eq("id", f.id).eq("status", "pendente");
    }
  } catch (_) { /* tenta na próxima */ }
  const { data } = await db.from("lic_faturas").select("*").eq("id", f.id).single();
  return data || f;
}

// ---------- ações públicas (a loja, pela chave) ----------
async function porChave(chave: unknown) {
  const k = normChave(chave);
  if (k.length < 10) return null;
  const { data } = await db.from("lic_clientes").select("*").eq("chave", fmtChave(k)).maybeSingle();
  return (data as Cli) || null;
}
async function acaoCheck(b: Record<string, any>) {
  const c = await porChave(b.chave);
  if (!c) return json({ ok: false, erro: "Chave de licença inválida." }, 404);
  const pl = await planoDe(c);
  const upd: Record<string, unknown> = { ultimo_check: new Date().toISOString() };
  if (b.app) upd.ultimo_app = String(b.app).slice(0, 20);
  if (b.ver) upd.ultima_versao = String(b.ver).slice(0, 20);
  // primeiro contato: o teste começa agora
  if (!c.teste_ate && !c.vence_em) { upd.teste_ate = addDays(todayBrt(), pl?.dias_teste ?? 14); c.teste_ate = upd.teste_ate; }
  await db.from("lic_clientes").update(upd).eq("id", c.id);
  const e = estado(c, pl);
  // a cobrança do mês fica pronta uns 7 dias antes (ou já em atraso), sem a loja precisar pedir
  let fat: Cli | null = null;
  if (c.situacao === "auto" && (pl?.preco_centavos ?? 0) > 0 && e.dias <= 7) {
    try { const g = await garantirFatura(c, pl); if (g.ok) fat = g.fatura; } catch (_) { /* a loja ainda consegue pedir depois */ }
  }
  return json({
    ok: true, token: await emitirToken(c, pl), estado: e, loja: c.nome, plano: pl?.nome || "", preco_centavos: pl?.preco_centavos ?? 0,
    fatura: fat ? { id: fat.id, valor_centavos: fat.valor_centavos, venc: fat.venc } : null,
  });
}
async function acaoFatura(b: Record<string, any>) {
  const c = await porChave(b.chave);
  if (!c) return json({ ok: false, erro: "Chave de licença inválida." }, 404);
  if (c.situacao === "isenta") return json({ ok: false, erro: "Esta loja é isenta de mensalidade." }, 422);
  const pl = await planoDe(c);
  const g = await garantirFatura(c, pl);
  if (!g.ok) return json({ ok: false, erro: g.erro }, 422);
  return json({ ok: true, fatura: faturaPub(g.fatura) });
}
async function acaoFaturaStatus(b: Record<string, any>) {
  const c = await porChave(b.chave);
  if (!c) return json({ ok: false, erro: "Chave de licença inválida." }, 404);
  const { data: f } = await db.from("lic_faturas").select("*").eq("id", String(b.id || "")).eq("cliente_id", c.id).maybeSingle();
  if (!f) return json({ ok: false, erro: "Cobrança não encontrada." }, 404);
  const nf = await syncFatura(f);
  const out: Record<string, unknown> = { ok: true, status: nf.status };
  if (nf.status === "paga") { const { data: c2 } = await db.from("lic_clientes").select("*").eq("id", c.id).single(); out.token = await emitirToken(c2, await planoDe(c2)); }
  return json(out);
}
async function acaoHook(req: Request, url: URL) {
  let id = url.searchParams.get("data.id") || url.searchParams.get("id") || "";
  try { const b = await req.clone().json(); id = String(b?.data?.id || b?.id || id || ""); } catch (_) { /* sem corpo */ }
  if (!id) return json({ ok: true });
  try {
    const r = await mp("/v1/payments/" + encodeURIComponent(id));
    if (r.ok) {
      const p = await r.json(), ref = String(p.external_reference || "");
      if (ref.startsWith("lic:")) {
        const { data: f } = await db.from("lic_faturas").select("*").eq("id", ref.slice(4)).maybeSingle();
        if (f && String(f.mp_payment_id) === String(p.id)) await syncFatura(f);
      }
    }
  } catch (_) { /* o Mercado Pago repete o aviso */ }
  return json({ ok: true });
}

// ---------- ações do painel (só e-mails de LIC_ADMIN_EMAILS) ----------
async function adminEmail(req: Request): Promise<string | null> {
  const t = (req.headers.get("authorization") || "").replace(/^Bearer /i, "");
  if (!t) return null;
  const { data } = await db.auth.getUser(t);
  const em = String(data?.user?.email || "").toLowerCase();
  const ok = (Deno.env.get("LIC_ADMIN_EMAILS") || "").toLowerCase().split(/[,;\s]+/).filter(Boolean);
  return em && ok.includes(em) ? em : null;
}
async function listar() {
  const [{ data: cs }, { data: pls }, { data: fs }] = await Promise.all([
    db.from("lic_clientes").select("*").order("nome"), db.from("lic_plans").select("*").order("created_at"),
    db.from("lic_faturas").select("*").order("created_at", { ascending: false }).limit(500),
  ]);
  const hoje = todayBrt();
  const out = (cs || []).map((c) => {
    const pl = (pls || []).find((p) => p.id === c.plan_id) || (pls || []).find((p) => p.ativo) || null;
    const aberta = (fs || []).find((f) => f.cliente_id === c.id && f.status === "pendente") || null;
    const ultima = (fs || []).find((f) => f.cliente_id === c.id && f.status === "paga") || null;
    return { ...c, estado: estado(c, pl as Plano, hoje), plano: pl?.nome || "", preco_centavos: pl?.preco_centavos ?? 0, fatura_aberta: aberta ? faturaPub(aberta) : null, ultima_paga: ultima ? { ref: ultima.ref, paga_em: ultima.paga_em } : null };
  });
  return { clientes: out, planos: pls || [] };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);
  FN = url.pathname.split("/").filter(Boolean).pop() || "licenca";
  try {
    if (url.searchParams.get("hook") === "1") return await acaoHook(req, url);
    if (req.method !== "POST") return json({ ok: false, erro: "Use POST." }, 405);
    const b = await req.json().catch(() => ({})) as Record<string, any>;
    const a = String(b.action || "");

    // públicas
    if (a === "pub") { const k = await keys(false); return k ? json({ ok: true, pub: k.pubJwk }) : json({ ok: false, erro: "Servidor de licenças ainda sem chave de assinatura." }, 503); }
    if (a === "check") return await acaoCheck(b);
    if (a === "lojas") { // usada pelo GitHub Actions para montar o app de cada loja (só dados públicos)
      const t = Deno.env.get("LIC_LOJAS_TOKEN");
      if (!t || String(b.token || "") !== t) return json({ ok: false, erro: "Não autorizado." }, 403);
      const { data } = await db.from("lic_clientes").select("slug,nome,sb_url,sb_anon,situacao").not("slug", "is", null).not("sb_url", "is", null).not("sb_anon", "is", null);
      return json({ ok: true, lojas: (data || []).filter((c) => c.situacao !== "bloqueada").map((c) => ({ slug: c.slug, nome: c.nome, sbUrl: c.sb_url, sbKey: c.sb_anon })) });
    }
    if (a === "fatura") return await acaoFatura(b);
    if (a === "fatura_status") return await acaoFaturaStatus(b);

    // painel
    const adm = await adminEmail(req);
    if (!adm) return json({ ok: false, erro: Deno.env.get("LIC_ADMIN_EMAILS") ? "Este usuário não é administrador de licenças." : "Defina o segredo LIC_ADMIN_EMAILS na função." }, 403);

    if (a === "cnpj_buscar") { // preenche o cadastro da loja a partir do CNPJ (dados públicos da Receita)
      const c = cnpjLimpo(b.cnpj);
      if (c.length !== 14) return json({ ok: false, erro: "O CNPJ precisa ter 14 caracteres." }, 422);
      if (!cnpjValido(c)) return json({ ok: false, erro: "CNPJ inválido (confira os dígitos)." }, 422);
      return json({ cnpj: c, ...(await buscarCnpj(c)) });
    }
    if (a === "admin_init") { const k = await keys(true); return json({ ok: true, pub: k!.pubJwk, mp: !!Deno.env.get("MP_ACCESS_TOKEN"), url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/${FN}` }); }
    if (a === "listar") return json({ ok: true, ...(await listar()) });
    if (a === "atividade") { // últimos acontecimentos de todas as lojas (pagou, cobrança criada, bloqueio...) para o painel avisar
      const { data: evs } = await db.from("lic_eventos").select("id,cliente_id,tipo,detalhe,em").order("id", { ascending: false }).limit(40);
      const ids = [...new Set((evs || []).map((e: Cli) => e.cliente_id).filter(Boolean))];
      const { data: cs } = ids.length ? await db.from("lic_clientes").select("id,nome").in("id", ids) : { data: [] };
      const nome = new Map((cs || []).map((c: Cli) => [c.id, c.nome]));
      return json({ ok: true, eventos: (evs || []).map((e: Cli) => ({ id: e.id, tipo: e.tipo, em: e.em, loja: nome.get(e.cliente_id) || "", ref: e.detalhe?.ref || null, forma: e.detalhe?.forma || null, valor_centavos: e.detalhe?.valor_centavos ?? null, vence_em: e.detalhe?.vence_em || null, tardio: !!e.detalhe?.tardio })) });
    }

    if (a === "plano_salvar") {
      const row = { nome: String(b.nome || "").trim().slice(0, 60), preco_centavos: Math.max(0, Math.round(Number(b.preco_centavos) || 0)), dias_teste: Math.min(90, Math.max(0, Math.round(Number(b.dias_teste) || 0))), dias_carencia: Math.min(30, Math.max(0, Math.round(Number(b.dias_carencia) || 0))), off_dias: Math.min(60, Math.max(1, Math.round(Number(b.off_dias) || 10))) };
      if (!row.nome) return json({ ok: false, erro: "Dê um nome ao plano." }, 422);
      const grava = (r: Record<string, unknown>) => b.id ? db.from("lic_plans").update(r).eq("id", b.id) : db.from("lic_plans").insert(r);
      // "descricao" e "recursos" só mudam se vierem no corpo (painel antigo não apaga o que o novo gravou)
      const extra: Record<string, unknown> = {};
      if ("descricao" in b) extra.descricao = String(b.descricao || "").replace(/\r/g, "").split("\n").map((l) => l.trim().slice(0, 100)).filter(Boolean).slice(0, 12).join("\n") || null;
      if ("recursos" in b) {
        const rec = recursosLimpos(b.recursos);
        if (rec === undefined) return json({ ok: false, erro: "Lista de recursos inválida." }, 422);
        extra.recursos = rec;
      }
      let { error } = await grava({ ...row, ...extra });
      // coluna ainda não criada no banco (falta rodar o SQL): salva o plano sem ela e avisa
      const avisos: string[] = [];
      for (let i = 0; error && i < 2; i++) {
        const col = ["descricao", "recursos"].find((k) => k in extra && new RegExp(k, "i").test(error!.message));
        if (!col) break;
        if (col === "descricao") avisos.push("Plano salvo, mas o texto 'o que oferece' não foi gravado: rode no Supabase a linha nova do supabase-licencas.sql (alter table lic_plans add column descricao).");
        else if (extra.recursos !== null) avisos.push("Plano salvo, mas os recursos liberados não foram gravados (o plano continua sem restrição): rode no Supabase a linha nova do supabase-licencas.sql (alter table lic_plans add column recursos).");
        delete extra[col];
        ({ error } = await grava({ ...row, ...extra }));
      }
      if (error) return json({ ok: false, erro: error.message }, 422);
      return json(avisos.length ? { ok: true, aviso: avisos.join(" ") } : { ok: true });
    }
    if (a === "cliente_salvar") {
      const row: Record<string, unknown> = {
        nome: String(b.nome || "").trim().slice(0, 120), cnpj: cnpjLimpo(b.cnpj) || null,
        contato: String(b.contato || "").trim().slice(0, 80) || null, fone: String(b.fone || "").replace(/\D/g, "").slice(0, 15) || null,
        email: String(b.email || "").trim().slice(0, 120) || null,
        slug: String(b.slug || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40) || null,
        sb_url: /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(String(b.sb_url || "").trim()) ? String(b.sb_url).trim().replace(/\/$/, "") : null,
        sb_anon: String(b.sb_anon || "").trim().slice(0, 600) || null, obs: String(b.obs || "").trim().slice(0, 500) || null, plan_id: b.plan_id || null,
      };
      if (!row.nome) return json({ ok: false, erro: "Informe o nome da loja." }, 422);
      if (b.id) { const { error } = await db.from("lic_clientes").update(row).eq("id", b.id); return error ? json({ ok: false, erro: error.message }, 422) : json({ ok: true }); }
      const pl = row.plan_id ? ((await db.from("lic_plans").select("*").eq("id", row.plan_id).maybeSingle()).data as Plano) : await planoDe({});
      const { data, error } = await db.from("lic_clientes").insert({ ...row, chave: novaChave(), teste_ate: addDays(todayBrt(), pl?.dias_teste ?? 14) }).select("*").single();
      if (error) return json({ ok: false, erro: error.message }, 422);
      await ev(data.id, "criado", { por: adm });
      return json({ ok: true, cliente: data });
    }
    if (a === "cliente_acao") {
      const m: Record<string, string> = { bloquear: "bloqueada", liberar: "auto", isentar: "isenta", normal: "auto" };
      if (!m[String(b.acao)]) return json({ ok: false, erro: "Ação desconhecida." }, 422);
      const { error } = await db.from("lic_clientes").update({ situacao: m[String(b.acao)] }).eq("id", b.id);
      if (error) return json({ ok: false, erro: error.message }, 422);
      await ev(b.id, "situacao_" + b.acao, { por: adm }); return json({ ok: true });
    }
    if (a === "ativacao_gerar") { // código de primeiro acesso do app da loja (só o hash vai para o banco da loja)
      const { data: c } = await db.from("lic_clientes").select("id,nome").eq("id", b.id).maybeSingle();
      if (!c) return json({ ok: false, erro: "Loja não encontrada." }, 404);
      const dias = Math.min(60, Math.max(1, Math.round(Number(b.dias) || 14)));
      const al = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", r = crypto.getRandomValues(new Uint8Array(16));
      const cod = [...r].map((x) => al[x % al.length]).join("").match(/.{4}/g)!.join("-");
      const hash = await sha(normChave(cod));
      await db.from("lic_clientes").update({ ativ_hash: hash, ativ_exp: new Date(Date.now() + dias * 864e5).toISOString() }).eq("id", c.id);
      await ev(c.id, "ativacao_gerada", { por: adm, dias });
      return json({ ok: true, codigo: cod, dias, sql: `select ativar_loja('${hash}', ${dias});` });
    }
    if (a === "tecnico_codigo") { // código curto-prazo para o técnico abrir a área Avançada (fiscal, certificado, séries) no PC da loja
      const { data: c } = await db.from("lic_clientes").select("id,nome,chave").eq("id", b.id).maybeSingle();
      if (!c || !c.chave) return json({ ok: false, erro: "Loja não encontrada." }, 404);
      const horas = Math.min(24, Math.max(1, Math.round(Number(b.horas) || 2)));
      const iat = Math.floor(Date.now() / 1000);
      const cod = "T1." + await assinar({ v: 1, t: "tec", kid: (await sha(normChave(c.chave))).slice(0, 16), iat, exp: iat + horas * 3600, por: adm });
      await ev(c.id, "tecnico_codigo", { por: adm, horas });
      return json({ ok: true, codigo: cod, horas });
    }
    if (a === "cliente_estender") { // cortesia: soma dias ao fim do período atual
      const dias = Math.round(Number(b.dias) || 0);
      if (dias < 1 || dias > 365) return json({ ok: false, erro: "Informe de 1 a 365 dias." }, 422);
      const { data: c } = await db.from("lic_clientes").select("*").eq("id", b.id).single();
      const hoje = todayBrt(), e = estado(c, await planoDe(c), hoje), novo = addDays(maxYmd(e.ate, hoje), dias);
      const upd = c.vence_em && c.vence_em >= (c.teste_ate || "") ? { vence_em: novo } : { teste_ate: novo };
      await db.from("lic_clientes").update(upd).eq("id", c.id);
      await ev(c.id, "estendido", { dias, por: adm, ...upd }); return json({ ok: true });
    }
    if (a === "chave_nova") {
      const k = novaChave(); const { error } = await db.from("lic_clientes").update({ chave: k }).eq("id", b.id);
      if (error) return json({ ok: false, erro: error.message }, 422);
      await ev(b.id, "chave_nova", { por: adm }); return json({ ok: true, chave: k });
    }
    if (a === "fatura_criar") {
      const { data: c } = await db.from("lic_clientes").select("*").eq("id", b.id).single();
      const g = await garantirFatura(c, await planoDe(c));
      return g.ok ? json({ ok: true, fatura: faturaPub(g.fatura) }) : json({ ok: false, erro: g.erro }, 422);
    }
    if (a === "faturas") {
      const { data } = await db.from("lic_faturas").select("*").eq("cliente_id", b.id).order("created_at", { ascending: false }).limit(24);
      const { data: evs } = await db.from("lic_eventos").select("*").eq("cliente_id", b.id).order("em", { ascending: false }).limit(30);
      return json({ ok: true, faturas: (data || []).map(faturaPub), eventos: evs || [] });
    }
    if (a === "fatura_sync") {
      const { data: f } = await db.from("lic_faturas").select("*").eq("id", b.id).single();
      const nf = await syncFatura(f); return json({ ok: true, status: nf.status });
    }
    if (a === "fatura_baixar") { // recebeu por fora (dinheiro, transferência): renova a licença
      const { data: f } = await db.from("lic_faturas").select("*").eq("id", b.id).single();
      if (!f) return json({ ok: false, erro: "Cobrança não encontrada." }, 404);
      const ok = await marcarPaga(f, "baixa manual por " + adm);
      return json({ ok: true, renovado: ok });
    }
    if (a === "fatura_cancelar") {
      const { data: f } = await db.from("lic_faturas").select("*").eq("id", b.id).maybeSingle();
      if (f) await cancelarFatura(f);
      return json({ ok: true });
    }
    if (a === "cliente_excluir") {
      const { error } = await db.from("lic_clientes").delete().eq("id", b.id); return error ? json({ ok: false, erro: error.message }, 422) : json({ ok: true });
    }
    return json({ ok: false, erro: "Ação desconhecida." }, 400);
  } catch (e) {
    return json({ ok: false, erro: "Erro no servidor de licenças: " + String((e as Error)?.message || e).slice(0, 200) }, 500);
  }
});
