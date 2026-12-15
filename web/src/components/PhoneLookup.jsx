import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, LogOut, Phone } from 'lucide-react';
import { api, IS_SUPABASE } from '../api';
import { formatBRL, formatDay, formatPhone, todayKey, waLink } from '../utils';
import { PhoneInput, PixBox, ProductImage, Spinner } from './common';

const LAST_PHONE = 'ceg_consulta_telefone';
const readLast = () => {
  try { return localStorage.getItem(LAST_PHONE) || ''; } catch { return ''; }
};
const saveLast = (v) => {
  try { localStorage.setItem(LAST_PHONE, v); } catch { /* ignore */ }
};

// Login da cliente (versão Supabase): o token fica salvo neste aparelho
const TOKEN_KEY = 'ceg_cliente_token';
const readToken = () => {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
};
const saveToken = (v) => {
  try { if (v) localStorage.setItem(TOKEN_KEY, v); else localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
};
const fieldClass = 'w-full px-4 py-4 text-[17px] rounded-xl border border-[#DADDE8] outline-none focus:border-[#5B5BD6] focus:ring-4 focus:ring-[#5B5BD6]/15';
const mainButton = 'mt-4 w-full py-4 text-[17px] font-bold rounded-xl text-white bg-gradient-to-r from-[#5B5BD6] to-[#7676FF] hover:-translate-y-0.5 transition flex items-center justify-center gap-2';

const money = (v) => (v === '' || v === null || v === undefined ? '' : formatBRL(v));

function Status({ value, due }) {
  if (!value) return null;
  const style = {
    Pago: ['🟢', 'text-[#28A745]'],
    Pendente: ['🔴', 'text-[#D32F2F]'],
    Parcial: ['🟡', 'text-[#C88A00]']
  }[value] || ['', 'text-slate-600'];
  return (
    <span className={`font-bold whitespace-nowrap ${style[1]}`}>
      {style[0]} {value}
      {value !== 'Pago' && due && <span className="block text-[11px] font-semibold text-slate-500">até {formatDay(due)}</span>}
    </span>
  );
}

// Item do Pix parcelado: está no lote "Pix Parcelado" ou tem cobranças "Parcela 1/4"...
const isPix = (it) =>
  /pix\s*parcel/i.test(it.ceg || '') || (it.parcelas || []).some((p) => /parcela\s*\d+\s*\/\s*\d+/i.test(p.descricao || ''));

// Vencimento da parcela: a coluna própria ou, nas cobranças antigas, o "venc. 05/10/2026" da descrição
const parcelaVenc = (p) => {
  if (p.vencimento) return p.vencimento;
  const m = /venc\.?\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i.exec(p.descricao || '');
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
};

// "Parcela 2/4 — venc. 10/01/2027" → "Parcela 2/4"; "1ª fase — valor pago" → "Valor pago"
const parcelaLabel = (p, i, n) => {
  const m = /parcela\s*(\d+)\s*\/\s*(\d+)/i.exec(p.descricao || '');
  if (m) return `Parcela ${m[1]}/${m[2]}`;
  const d = String(p.descricao || '')
    .replace(/^\s*1ª\s*fase\s*[—–-]\s*/i, '')
    .replace(/\s*\(venc\.[^)]*\)\s*$/i, '')
    .replace(/\s*[—–-]\s*venc\..*$/i, '')
    .trim();
  if (/^parcela\s*\d/i.test(d)) return d;
  if (n > 1) return d && !/^valor do item$/i.test(d) ? d.charAt(0).toUpperCase() + d.slice(1) : `Parcela ${i + 1}/${n}`;
  return 'Valor do item';
};

// Central de Compras: a compradora digita o telefone e vê tudo o que comprou
export default function PhoneLookup() {
  const [phone, setPhone] = useState(readLast);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState(null);
  const [closed, setClosed] = useState({});
  const [tab, setTab] = useState('todas');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState(() => (IS_SUPABASE ? readToken() : ''));
  const [mustCreate, setMustCreate] = useState(false);
  const [newPass, setNewPass] = useState('');
  const [newPass2, setNewPass2] = useState('');
  const [semAcesso, setSemAcesso] = useState(false);
  const [pub, setPub] = useState({});

  const sairLocal = () => {
    saveToken('');
    setToken('');
    setData(null);
    setMustCreate(false);
    setPassword('');
  };

  const carregar = async (tk) => {
    setLoading(true);
    setError('');
    try {
      const res = await api('consultaCliente', { token: tk });
      setData(res);
      setClosed({});
      setTab('todas');
      setMustCreate(false);
    } catch (err) {
      setData(null);
      if (err.trocarSenha) setMustCreate(true);
      else if (err.sessionExpired) sairLocal();
      else setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const entrar = async (e) => {
    e.preventDefault();
    if (phone.replace(/\D/g, '').length < 10) return setError('Digite seu telefone com DDD.');
    if (!password) return setError('Digite sua senha ou o código que a loja te mandou.');
    setLoading(true);
    setError('');
    setSemAcesso(false);
    try {
      const res = await api('clienteEntrar', { whatsapp: phone, password });
      saveLast(phone);
      saveToken(res.token);
      setToken(res.token);
      setPassword('');
      if (res.trocarSenha) setMustCreate(true);
      else await carregar(res.token);
    } catch (err) {
      setError(err.message);
      setSemAcesso(!!err.semAcesso);
    } finally {
      setLoading(false);
    }
  };

  const criarSenha = async (e) => {
    e.preventDefault();
    if (newPass.length < 6) return setError('A senha precisa ter pelo menos 6 caracteres.');
    if (newPass !== newPass2) return setError('As duas senhas não são iguais.');
    setLoading(true);
    setError('');
    try {
      await api('clienteDefinirSenha', { token, password: newPass });
      setNewPass('');
      setNewPass2('');
      setMustCreate(false);
      await carregar(token);
    } catch (err) {
      if (err.sessionExpired) {
        sairLocal();
        setError('O tempo para criar a senha acabou. Entre de novo com o código.');
      } else setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const sair = async () => {
    const tk = token;
    sairLocal();
    try { await api('clienteSair', { token: tk }); } catch { /* já saiu deste aparelho */ }
  };

  const consultar = async (e) => {
    e?.preventDefault();
    if (phone.replace(/\D/g, '').length < 10) {
      setError('Digite seu telefone com DDD.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await api('consultaTelefone', { whatsapp: phone });
      setData(res);
      setClosed({});
      setTab('todas');
      saveLast(phone);
    } catch (err) {
      setData(null);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (IS_SUPABASE) {
      api('catalog').then((r) => setPub(r.config || {})).catch(() => {});
      if (token) carregar(token);
      return;
    }
    if (readLast()) consultar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // CEG → SET → itens
  const cegs = useMemo(() => {
    const out = [];
    (data?.items || []).forEach((it) => {
      let ceg = out.find((c) => c.name === it.ceg);
      if (!ceg) out.push((ceg = { name: it.ceg, sets: [] }));
      let set = ceg.sets.find((s) => s.name === it.set);
      if (!set) ceg.sets.push((set = { name: it.set, items: [] }));
      set.items.push(it);
    });
    return out;
  }, [data]);

  const items = data?.items || [];
  const pixItems = useMemo(() => (data?.items || []).filter(isPix), [data]);
  const totalSets = new Set(items.map((i) => `${i.ceg}|${i.set}`)).size;
  const owed = data?.totals?.owed || 0;
  const cfg = data?.config || {};

  return (
    <main className="max-w-[1250px] mx-auto px-3 sm:px-6 pt-6 space-y-6">
      {IS_SUPABASE ? (
        <div className="bg-white rounded-[18px] shadow-[0_8px_25px_rgba(0,0,0,.08)] p-6 sm:p-9">
          <h1 className="text-center text-3xl sm:text-[38px] font-bold text-[#5B5BD6] mb-6 sm:mb-7 leading-tight">Cantinho da Army</h1>
          {!token && (
            <form onSubmit={entrar} className="space-y-3">
              <PhoneInput value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Seu telefone com DDD" aria-label="Telefone" className={fieldClass} />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Sua senha (ou o código da loja)"
                aria-label="Senha"
                autoComplete="current-password"
                className={fieldClass}
              />
              <button disabled={loading} className={mainButton}>
                {loading && <Spinner className="w-5 h-5" />} Entrar
              </button>
              <p className="text-center text-sm text-slate-500 pt-1">
                Primeiro acesso ou esqueceu a senha? Peça seu <strong>código de acesso</strong> para a loja.
              </p>
              {pub.adminWhatsapp && (
                <a
                  href={waLink(pub.adminWhatsapp, `Oii! 💜 Quero meu código de acesso do site do Cantinho da Army.${phone ? ` Meu telefone é ${phone}.` : ''}`)}
                  target="_blank"
                  rel="noreferrer"
                  className={`w-full py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2 ${semAcesso ? 'bg-emerald-600 hover:bg-emerald-700 text-white' : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'}`}
                >
                  <Phone className="w-4 h-4" /> Pedir código no WhatsApp
                </a>
              )}
            </form>
          )}
          {token && mustCreate && (
            <form onSubmit={criarSenha} className="space-y-3">
              <p className="text-center font-bold text-slate-700">Bem-vinda! 💜 Crie sua senha</p>
              <p className="text-center text-sm text-slate-500">Use pelo menos 6 caracteres. Nas próximas vezes você entra com o telefone e essa senha.</p>
              <input type="password" value={newPass} onChange={(e) => setNewPass(e.target.value)} placeholder="Nova senha" aria-label="Nova senha" autoComplete="new-password" className={fieldClass} />
              <input type="password" value={newPass2} onChange={(e) => setNewPass2(e.target.value)} placeholder="Repita a senha" aria-label="Repita a senha" autoComplete="new-password" className={fieldClass} />
              <button disabled={loading} className={mainButton}>
                {loading && <Spinner className="w-5 h-5" />} Salvar senha e ver minhas compras
              </button>
            </form>
          )}
          {token && !mustCreate && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-slate-500">{loading ? 'Carregando suas compras...' : 'Você está conectada neste aparelho.'}</span>
              <button type="button" onClick={sair} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-[#DADDE8] text-sm font-bold text-[#5B5BD6] hover:bg-[#EEF2FF]">
                <LogOut className="w-4 h-4" /> Sair
              </button>
            </div>
          )}
          {error && <p className="mt-4 p-3 rounded-xl bg-rose-50 text-rose-700 text-sm font-semibold">{error}</p>}
        </div>
      ) : (
      <form onSubmit={consultar} className="bg-white rounded-[18px] shadow-[0_8px_25px_rgba(0,0,0,.08)] p-6 sm:p-9">
        <h1 className="text-center text-3xl sm:text-[38px] font-bold text-[#5B5BD6] mb-6 sm:mb-7 leading-tight">
          Cantinho da Army
        </h1>
        <PhoneInput
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="Digite seu telefone"
          aria-label="Telefone"
          className="w-full px-4 py-4 text-[17px] rounded-xl border border-[#DADDE8] outline-none focus:border-[#5B5BD6] focus:ring-4 focus:ring-[#5B5BD6]/15"
        />
        <button
          disabled={loading}
          className="mt-4 w-full py-4 text-[17px] font-bold rounded-xl text-white bg-gradient-to-r from-[#5B5BD6] to-[#7676FF] hover:-translate-y-0.5 transition flex items-center justify-center gap-2"
        >
          {loading && <Spinner className="w-5 h-5" />} Consultar
        </button>
        {error && <p className="mt-4 p-3 rounded-xl bg-rose-50 text-rose-700 text-sm font-semibold">{error}</p>}
      </form>
      )}

      {data && !data.buyer && (
        <div className="bg-white rounded-[18px] shadow-[0_8px_25px_rgba(0,0,0,.08)] p-7">
          <h3 className="font-bold text-lg">Nenhum pedido encontrado.</h3>
          <p className="text-sm text-slate-500 mt-1">
            {IS_SUPABASE ? 'Ainda não há compras neste telefone. Se você comprou com outro número, fale com a loja.' : 'Confira o número. Se você comprou com outro telefone, consulte por ele.'}
          </p>
        </div>
      )}

      {data?.buyer && (
        <>
          <div className="bg-white rounded-[18px] shadow-[0_8px_25px_rgba(0,0,0,.08)] p-6 sm:p-8">
            <div className="text-[28px] sm:text-[32px] font-bold leading-tight">{data.buyer.name}</div>
            <div className="mt-2 text-[17px] text-[#777] flex items-center gap-2">
              <Phone className="w-4 h-4 text-pink-600" /> {formatPhone(data.buyer.whatsapp)}
            </div>
            <div className="grid grid-cols-3 gap-3 sm:gap-[18px] mt-7">
              {[['Itens', items.length], ['SETs', totalSets], ['CEGs', cegs.length]].map(([label, n]) => (
                <div key={label} className="bg-[#F8F9FD] border border-[#E8EBF4] rounded-[14px] p-4 sm:p-5 text-center">
                  {label}
                  <strong className="block text-3xl text-[#5B5BD6] mt-2">{n}</strong>
                </div>
              ))}
            </div>
            <div className={`mt-4 rounded-[14px] p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 ${owed > 0 ? 'bg-rose-50 border border-rose-200' : 'bg-emerald-50 border border-emerald-200'}`}>
              <div>
                <span className="text-sm font-semibold text-slate-600">{owed > 0 ? 'Falta pagar' : 'Tudo pago 💜'}</span>
                {owed > 0 && <strong className="block text-2xl text-[#D32F2F]">{formatBRL(owed)}</strong>}
              </div>
              <span className="text-sm text-slate-600">Já pago: <strong className="text-[#28A745]">{formatBRL(data.totals.paid)}</strong></span>
            </div>
            {owed > 0 && (
              <div className="mt-4 space-y-2">
                <PixBox config={cfg} />
                {cfg.adminWhatsapp && (
                  <a
                    href={waLink(cfg.adminWhatsapp, `Oii! 💜 Sou ${data.buyer.name} (${formatPhone(data.buyer.whatsapp)}). Segue o comprovante do pagamento:`)}
                    target="_blank"
                    rel="noreferrer"
                    className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm flex items-center justify-center gap-2"
                  >
                    <Phone className="w-4 h-4" /> Enviar comprovante no WhatsApp
                  </a>
                )}
              </div>
            )}
          </div>

          {pixItems.length > 0 && (
            <div role="tablist" className="grid grid-cols-2 gap-2 bg-white rounded-[18px] shadow-[0_8px_25px_rgba(0,0,0,.08)] p-2">
              {[['todas', `🛍️ Todas as compras (${items.length})`], ['pix', `💳 Pix Parcelado (${pixItems.length})`]].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  onClick={() => setTab(key)}
                  className={`py-3 px-2 rounded-xl text-sm sm:text-base font-bold transition ${tab === key ? 'bg-gradient-to-r from-[#5B5BD6] to-[#7676FF] text-white' : 'text-[#5B5BD6] hover:bg-[#EEF2FF]'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {tab === 'pix' && pixItems.length > 0 && <PixTab items={pixItems} />}

          {tab === 'todas' && cegs.map((ceg) => {
            const open = !closed[ceg.name];
            return (
              <section key={ceg.name} className="bg-white rounded-[18px] shadow-[0_8px_25px_rgba(0,0,0,.08)] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setClosed({ ...closed, [ceg.name]: open })}
                  className="w-full text-left px-5 sm:px-6 py-[18px] bg-gradient-to-r from-[#5B5BD6] to-[#7272FF] text-white text-lg sm:text-[22px] font-bold tracking-wide flex items-center gap-2 uppercase"
                >
                  {open ? <ChevronDown className="w-5 h-5 shrink-0" /> : <ChevronRight className="w-5 h-5 shrink-0" />}
                  📦 {ceg.name}
                </button>
                {open && ceg.sets.map((set) => (
                  <div key={set.name}>
                    <div className="bg-[#EEF2FF] px-5 py-[15px] text-[15px] sm:text-[17px] font-bold text-[#444] border-y border-[#E8EBF4] uppercase">
                      📁 {set.name}
                    </div>
                    {/* Celular: um cartão por item */}
                    <div className="md:hidden divide-y divide-[#EEE]">
                      {set.items.map((it, i) => <ItemCard key={i} it={it} />)}
                    </div>
                    {/* Computador: tabela igual à planilha */}
                    <table className="hidden md:table w-full border-collapse text-sm">
                      <thead className="bg-[#F7F8FC]">
                        <tr>
                          {['Item', 'Valor Item', 'Pgto Item', 'Valor Frete', 'Pgto Frete', 'Taxa Alfândega', 'Pgto Alfândega', 'Andamento', 'Observações'].map((h, i) => (
                            <th key={h} className={`p-3.5 border-b-2 border-[#E8EBF4] font-bold ${i === 0 ? 'text-left pl-[22px]' : 'text-center'}`}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {set.items.map((it, i) => (
                          <tr key={i} className="border-b border-[#EEE] hover:bg-[#FAFBFF] text-center">
                            <td className="p-3.5 pl-[22px] text-left">
                              <span className="flex items-center gap-2.5">
                                {it.image && <ProductImage src={it.image} className="w-10 h-10 rounded-lg border border-[#E8EBF4] shrink-0" emojiSize="text-sm" />}
                                <strong className="uppercase">{it.quantity > 1 ? `${it.quantity}x ` : ''}{it.item}</strong>
                              </span>
                            </td>
                            <td className="p-3.5">{money(it.valorItem)}</td>
                            <td className="p-3.5"><Status value={it.pgtoItem} due={it.vencimento} /></td>
                            <td className="p-3.5">{money(it.valorFrete)}</td>
                            <td className="p-3.5"><Status value={it.pgtoFrete} /></td>
                            <td className="p-3.5">{money(it.taxaAlfandega)}</td>
                            <td className="p-3.5"><Status value={it.pgtoAlfandega} /></td>
                            <td className="p-3.5">{it.andamento}</td>
                            <td className="p-3.5 text-left max-w-[16rem]">{it.observacoes}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </section>
            );
          })}
        </>
      )}
    </main>
  );
}

// Aba do Pix parcelado: cada item com o quanto já foi pago e a lista das parcelas
function PixTab({ items }) {
  const hoje = todayKey();
  const valor = (list, pago) => list.filter((p) => !!p.pago === pago).reduce((t, p) => t + Number(p.valor || 0), 0);
  const todas = items.flatMap((it) => it.parcelas || []);
  const totalPago = valor(todas, true);
  const totalFalta = valor(todas, false);

  return (
    <section className="bg-white rounded-[18px] shadow-[0_8px_25px_rgba(0,0,0,.08)] overflow-hidden">
      <div className="px-5 sm:px-6 py-[18px] bg-gradient-to-r from-[#5B5BD6] to-[#7272FF] text-white">
        <div className="text-lg sm:text-[22px] font-bold tracking-wide uppercase">💳 Pix Parcelado</div>
        {todas.length > 0 && (
          <div className="mt-1 text-sm font-semibold text-white/90">
            Já pago: {formatBRL(totalPago)} · Falta: {formatBRL(totalFalta)}
          </div>
        )}
      </div>
      <div className="divide-y divide-[#EEE]">
        {items.map((it, idx) => {
          const parcelas = (it.parcelas || [])
            .map((p) => ({ ...p, vencimento: parcelaVenc(p) }))
            .sort((a, b) => (!a.vencimento !== !b.vencimento ? (a.vencimento ? -1 : 1) : a.vencimento < b.vencimento ? -1 : a.vencimento > b.vencimento ? 1 : 0));
          const pago = valor(parcelas, true);
          const total = parcelas.length ? pago + valor(parcelas, false) : Number(it.valorItem || 0);
          const pct = total > 0 ? Math.round((pago / total) * 100) : 0;
          return (
            <div key={idx} className="p-4 sm:p-6 space-y-3">
              <div className="flex items-center gap-3">
                {it.image && <ProductImage src={it.image} className="w-14 h-14 rounded-xl border border-[#E8EBF4] shrink-0" emojiSize="text-base" />}
                <div className="min-w-0 flex-1">
                  <strong className="block uppercase leading-tight">{it.set}</strong>
                  <span className="text-xs font-semibold text-[#5B5BD6] uppercase">
                    {it.quantity > 1 ? `${it.quantity}x ` : ''}{it.item}{it.andamento ? ` · ${it.andamento}` : ''}
                  </span>
                </div>
                <div className="text-right shrink-0">
                  <span className="block text-xs text-slate-500">Total</span>
                  <strong className="text-lg">{formatBRL(total)}</strong>
                </div>
              </div>

              {parcelas.length > 0 ? (
                <>
                  <div>
                    <div className="flex justify-between text-xs font-semibold text-slate-600 mb-1">
                      <span>Pago {formatBRL(pago)}</span>
                      <span>Falta {formatBRL(total - pago)}</span>
                    </div>
                    <div className="h-2.5 rounded-full bg-[#EEF2FF] overflow-hidden">
                      <div className="h-full bg-[#28A745] rounded-full" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                  <ul className="rounded-xl bg-[#F8F9FD] border border-[#E8EBF4] divide-y divide-[#E8EBF4] text-sm">
                    {parcelas.map((p, i) => {
                      const atrasada = !p.pago && p.vencimento && p.vencimento < hoje;
                      return (
                        <li key={i} className="flex items-center justify-between gap-2 px-3 py-2.5">
                          <span className="min-w-0">
                            <span className="block font-semibold text-slate-700">{parcelaLabel(p, i, parcelas.length)}</span>
                            {p.vencimento && <span className="text-xs text-slate-500">vence {formatDay(p.vencimento)}</span>}
                          </span>
                          <span className="flex items-center gap-3 text-right shrink-0">
                            <span className="font-semibold">{formatBRL(p.valor)}</span>
                            <span className={`font-bold whitespace-nowrap ${p.pago ? 'text-[#28A745]' : atrasada ? 'text-[#D32F2F]' : 'text-[#C88A00]'}`}>
                              {p.pago ? '🟢 Paga' : atrasada ? '🔴 Atrasada' : '🟡 A pagar'}
                            </span>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </>
              ) : (
                <p className="text-sm"><Status value={it.pgtoItem} due={it.vencimento} /></p>
              )}
              {it.observacoes && <p className="text-xs text-slate-600"><strong>Obs.:</strong> {it.observacoes}</p>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function ItemCard({ it }) {
  const rows = [
    ['Item', it.valorItem, it.pgtoItem, it.vencimento],
    ['Frete', it.valorFrete, it.pgtoFrete],
    ['Taxa alfândega', it.taxaAlfandega, it.pgtoAlfandega]
  ].filter((r) => r[1] !== '' && r[1] !== undefined);
  return (
    <div className="p-4 space-y-2.5">
      <div className="flex items-center gap-3">
        {it.image && <ProductImage src={it.image} className="w-14 h-14 rounded-xl border border-[#E8EBF4] shrink-0" emojiSize="text-base" />}
        <div className="min-w-0">
          <strong className="block uppercase">{it.quantity > 1 ? `${it.quantity}x ` : ''}{it.item}</strong>
          {it.andamento && <span className="text-xs font-semibold text-[#5B5BD6]">{it.andamento}</span>}
        </div>
      </div>
      <div className="rounded-xl bg-[#F8F9FD] border border-[#E8EBF4] divide-y divide-[#E8EBF4] text-sm">
        {rows.map(([label, value, status, due]) => (
          <div key={label} className="flex items-center justify-between gap-2 px-3 py-2">
            <span className="text-slate-600">{label}</span>
            <span className="flex items-center gap-3 text-right">
              <span className="font-semibold">{money(value)}</span>
              <Status value={status} due={due} />
            </span>
          </div>
        ))}
      </div>
      {it.observacoes && <p className="text-xs text-slate-600"><strong>Obs.:</strong> {it.observacoes}</p>}
    </div>
  );
}
