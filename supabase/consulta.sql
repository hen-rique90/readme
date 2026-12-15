-- ===========================================================================
-- Funções públicas do site (a única coisa que quem não é ADM consegue usar)
-- ===========================================================================

-- Telefone: só DDD + número (tira o 55)
create or replace function public.ceg_fone(v text) returns text
language sql immutable as $$
  select case when length(d) >= 12 and left(d, 2) = '55' then substr(d, 3) else d end
  from (select regexp_replace(coalesce(v, ''), '\D', '', 'g') as d) x
$$;

-- Valor em reais guardado como texto ("95", "R$ 1.234,50") → número
create or replace function public.ceg_num(v text) returns numeric
language plpgsql immutable as $$
declare s text := regexp_replace(coalesce(v, ''), '[R$\s]', '', 'g');
begin
  if position(',' in s) > 0 then s := replace(replace(s, '.', ''), ',', '.'); end if;
  if s !~ '^-?[0-9]+(\.[0-9]+)?$' then return 0; end if;
  return round(s::numeric, 2);
end $$;

-- Data em texto → 'aaaa-mm-dd' (aceita ISO e dd/mm/aaaa)
create or replace function public.ceg_dia(v text) returns text
language sql immutable as $$
  select case
    when coalesce(v, '') ~ '^\d{4}-\d{2}-\d{2}' then left(v, 10)
    when coalesce(v, '') ~ '^\d{1,2}/\d{1,2}/\d{4}$' then
      split_part(v, '/', 3) || '-' || lpad(split_part(v, '/', 2), 2, '0') || '-' || lpad(split_part(v, '/', 1), 2, '0')
    else '' end
$$;

-- Em qual coluna a cobrança entra (pela descrição)
create or replace function public.ceg_tipo(descricao text) returns text
language sql immutable as $$
  select case
    when lower(coalesce(descricao, '')) ~ '(alf[aâ]ndeg|taxa|imposto|tribut)' then 'alfandega'
    when lower(coalesce(descricao, '')) ~ '(frete|envio|correios)' then 'frete'
    else 'item' end
$$;

-- "Álbum Arirang — Jin" → "Álbum Arirang" (o membro vai na coluna Item)
create or replace function public.ceg_set(nome text, membro text) returns text
language sql immutable as $$
  select case when coalesce(membro, '') = '' then coalesce(nome, '')
    else coalesce(nullif(regexp_replace(coalesce(nome, ''),
      '\s*[—–-]\s*' || regexp_replace(trim(membro), '([.*+?^${}()|\[\]\\])', '\\\1', 'g') || '\s*$', '', 'i'), ''), nome)
  end
$$;

create or replace function public.config_publica() returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_object_agg(chave, valor), '{}'::json)
  from public.config
  where chave in ('storeName', 'pixKey', 'pixName', 'adminWhatsapp', 'noticeBanner')
$$;

-- Consulta pelo telefone: nome, itens (CEG → SET → item) e totais
create or replace function public.consulta_telefone(telefone text) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  fone text := public.ceg_fone(telefone);
  cfg json;
  resultado json;
begin
  if length(fone) < 10 or length(fone) > 11 then
    raise exception 'Digite o telefone com DDD, ex: (11) 98888-7777.';
  end if;

  select json_build_object(
    'pixKey', coalesce(max(valor) filter (where chave = 'pixKey'), ''),
    'pixName', coalesce(max(valor) filter (where chave = 'pixName'), ''),
    'adminWhatsapp', coalesce(max(valor) filter (where chave = 'adminWhatsapp'), ''),
    'storeName', coalesce(max(valor) filter (where chave = 'storeName'), ''))
  into cfg from config;

  with ped as (
    select p.id_pedido as id, p.data as criado, p.pos, regexp_replace(trim(p.nome), '\s+', ' ', 'g') as nome,
      coalesce(nullif(trim(p.lote), ''), 'Outros') as ceg, public.ceg_set(p.produto, p.membro) as set_nome,
      coalesce(nullif(trim(p.membro), ''), p.produto) as item, greatest(1, floor(public.ceg_num(p.qtd))) as qtd,
      coalesce(nullif(trim(p.foto), ''), pr.foto_url, '') as foto, public.ceg_num(p.total_item_r) as total,
      p.status as andamento, p.observacao as obs
    from pedidos p
    left join produtos pr on pr.id = p.id_produto
    where public.ceg_fone(p.whatsapp) = fone and p.status <> 'Cancelado'
  ),
  cob as (
    select c.id_pedido as pedido, public.ceg_tipo(c.descricao) as tipo, public.ceg_num(c.valor_r) as valor,
      c.status = 'Pago' as pago, public.ceg_dia(c.vencimento) as venc, coalesce(c.descricao, '') as descricao
    from cobrancas c
    where c.status <> 'Cancelada' and c.id_pedido in (select id from ped)
  ),
  por_tipo as (
    select pedido, tipo, sum(valor) as valor,
      case when bool_and(pago) then 'Pago' when bool_or(pago) then 'Parcial' else 'Pendente' end as situacao
    from cob group by pedido, tipo
  ),
  linhas as (
    select p.*,
      i.valor as v_item, i.situacao as s_item, f.valor as v_frete, f.situacao as s_frete, a.valor as v_alf, a.situacao as s_alf,
      (select min(venc) from cob c where c.pedido = p.id and not c.pago and c.venc <> '') as venc
    from ped p
    left join por_tipo i on i.pedido = p.id and i.tipo = 'item'
    left join por_tipo f on f.pedido = p.id and f.tipo = 'frete'
    left join por_tipo a on a.pedido = p.id and a.tipo = 'alfandega'
  ),
  conta as (
    select regexp_replace(trim(nome), '\s+', ' ', 'g') as nome from clientes
    where public.ceg_fone(whatsapp) = fone and trim(nome) <> '' limit 1
  ),
  mais_usado as (
    select nome from ped where nome <> '' group by nome order by count(*) desc, max(criado) desc limit 1
  )
  select case when not exists (select 1 from ped) then
    json_build_object('buyer', null, 'items', '[]'::json, 'totals', json_build_object('owed', 0, 'paid', 0), 'config', cfg)
  else json_build_object(
    'buyer', json_build_object('name', coalesce((select nome from conta), (select nome from mais_usado), ''), 'whatsapp', fone),
    'items', (select json_agg(json_build_object(
      'ceg', ceg, 'set', set_nome, 'item', item, 'quantity', qtd, 'image', foto,
      'valorItem', coalesce(v_item, total),
      'pgtoItem', coalesce(s_item, ''),
      'valorFrete', coalesce(to_json(v_frete), '""'::json),
      'pgtoFrete', coalesce(s_frete, ''),
      'taxaAlfandega', coalesce(to_json(v_alf), '""'::json),
      'pgtoAlfandega', coalesce(s_alf, ''),
      'andamento', andamento, 'observacoes', obs,
      'vencimento', coalesce(venc, ''),
      'parcelas', coalesce((select json_agg(json_build_object(
          'descricao', c.descricao, 'valor', c.valor, 'pago', c.pago, 'vencimento', c.venc)
          order by (c.venc = ''), c.venc, c.descricao)
        from cob c where c.pedido = linhas.id and c.tipo = 'item'), '[]'::json)
    ) order by criado, pos) from linhas),
    'totals', json_build_object(
      'owed', coalesce((select sum(valor) from cob where not pago), 0),
      'paid', coalesce((select sum(valor) from cob where pago), 0)),
    'config', cfg)
  end into resultado;
  return resultado;
end $$;

grant execute on function public.consulta_telefone(text) to authenticated;
grant execute on function public.config_publica() to anon, authenticated;

-- ===========================================================================
-- Login das clientes: telefone + senha
-- A ADM gera um código (painel → Compradoras → Código de acesso) e manda pelo
-- WhatsApp. A cliente entra com telefone + código e cria a senha dela.
-- A senha fica em clientes.senha_protegida (bcrypt, sal = 'bcrypt').
-- ===========================================================================
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.cliente_sessoes (
  token_hash text primary key,
  whatsapp text not null,
  troca_senha boolean not null default false,
  criada timestamptz not null default now(),
  expira timestamptz not null
);
alter table public.cliente_sessoes enable row level security;
revoke all on public.cliente_sessoes from anon, authenticated;

create table if not exists public.cliente_tentativas (
  whatsapp text primary key,
  falhas int not null default 0,
  ultima timestamptz not null default now()
);
alter table public.cliente_tentativas enable row level security;
revoke all on public.cliente_tentativas from anon, authenticated;

-- Token da cliente → sessão válida (ou nada)
create or replace function public.ceg_sessao(token text) returns public.cliente_sessoes
language sql stable security definer set search_path = public, extensions as $$
  select s.* from public.cliente_sessoes s
  where s.token_hash = encode(extensions.digest(coalesce(token, ''), 'sha256'), 'hex')
    and s.expira > now()
    and exists (select 1 from public.clientes c
                where public.ceg_fone(c.whatsapp) = s.whatsapp and c.sal = 'bcrypt' and c.senha_protegida <> '')
  limit 1
$$;
revoke execute on function public.ceg_sessao(text) from public, anon, authenticated;

create or replace function public.cliente_entrar(telefone text, senha text) returns json
language plpgsql volatile security definer set search_path = public, extensions as $$
declare
  fone text := public.ceg_fone(telefone);
  cli record;
  t record;
  token text;
  troca boolean;
begin
  if length(fone) < 10 or length(fone) > 11 then
    return json_build_object('ok', false, 'error', 'Digite o telefone com DDD, ex: (11) 98888-7777.');
  end if;
  select * into t from public.cliente_tentativas where whatsapp = fone;
  if found and t.falhas >= 8 and t.ultima > now() - interval '15 minutes' then
    return json_build_object('ok', false, 'error', 'Muitas tentativas. Aguarde 15 minutos ou peça um código novo para a loja.');
  end if;
  select * into cli from public.clientes
    where public.ceg_fone(whatsapp) = fone and sal = 'bcrypt' and senha_protegida <> '' limit 1;
  if not found then
    return json_build_object('ok', false, 'semAcesso', true,
      'error', 'Esse telefone ainda não tem acesso. Peça seu código de acesso para a loja pelo WhatsApp.');
  end if;
  if extensions.crypt(coalesce(senha, ''), cli.senha_protegida) <> cli.senha_protegida then
    insert into public.cliente_tentativas (whatsapp, falhas, ultima) values (fone, 1, now())
    on conflict (whatsapp) do update set
      falhas = case when public.cliente_tentativas.ultima < now() - interval '15 minutes' then 1
                    else public.cliente_tentativas.falhas + 1 end,
      ultima = now();
    return json_build_object('ok', false, 'error', 'Senha ou código incorreto.');
  end if;
  delete from public.cliente_tentativas where whatsapp = fone;
  delete from public.cliente_sessoes where expira < now();
  troca := upper(coalesce(cli.trocar_senha, '')) = 'SIM';
  token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.cliente_sessoes (token_hash, whatsapp, troca_senha, expira)
  values (encode(extensions.digest(token, 'sha256'), 'hex'), fone, troca,
          now() + case when troca then interval '1 hour' else interval '180 days' end);
  update public.clientes set ultimo_acesso = to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    where whatsapp = cli.whatsapp;
  return json_build_object('ok', true, 'token', token, 'trocarSenha', troca);
end $$;

create or replace function public.cliente_definir_senha(token text, nova text, atual text default '') returns json
language plpgsql volatile security definer set search_path = public, extensions as $$
declare
  s public.cliente_sessoes;
  cli record;
begin
  s := public.ceg_sessao(token);
  if s.token_hash is null then
    return json_build_object('ok', false, 'sessionExpired', true, 'error', 'Sua sessão expirou. Entre de novo.');
  end if;
  if length(coalesce(nova, '')) < 6 then
    return json_build_object('ok', false, 'error', 'A senha precisa ter pelo menos 6 caracteres.');
  end if;
  if length(nova) > 100 then
    return json_build_object('ok', false, 'error', 'Senha longa demais.');
  end if;
  select * into cli from public.clientes where public.ceg_fone(whatsapp) = s.whatsapp and sal = 'bcrypt' limit 1;
  if not s.troca_senha and extensions.crypt(coalesce(atual, ''), cli.senha_protegida) <> cli.senha_protegida then
    return json_build_object('ok', false, 'error', 'Senha atual incorreta.');
  end if;
  update public.clientes
    set senha_protegida = extensions.crypt(nova, extensions.gen_salt('bf')), sal = 'bcrypt', trocar_senha = ''
    where whatsapp = cli.whatsapp;
  delete from public.cliente_sessoes where whatsapp = s.whatsapp and token_hash <> s.token_hash;
  update public.cliente_sessoes set troca_senha = false, expira = now() + interval '180 days'
    where token_hash = s.token_hash;
  return json_build_object('ok', true);
end $$;

create or replace function public.consulta_cliente(token text) returns json
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  s public.cliente_sessoes;
begin
  s := public.ceg_sessao(token);
  if s.token_hash is null then
    return json_build_object('ok', false, 'sessionExpired', true, 'error', 'Sua sessão expirou. Entre de novo.');
  end if;
  if s.troca_senha then
    return json_build_object('ok', false, 'trocarSenha', true, 'error', 'Crie sua senha para continuar.');
  end if;
  return json_build_object('ok', true, 'dados', public.consulta_telefone(s.whatsapp));
end $$;

create or replace function public.cliente_sair(token text) returns json
language sql volatile security definer set search_path = public, extensions as $$
  delete from public.cliente_sessoes where token_hash = encode(extensions.digest(coalesce(token, ''), 'sha256'), 'hex');
  select json_build_object('ok', true);
$$;

-- ADM: gera o código de acesso (vale até ser usado; o código anterior e as sessões param de valer)
create or replace function public.adm_gerar_codigo(telefone text) returns json
language plpgsql volatile security definer set search_path = public, extensions as $$
declare
  fone text := public.ceg_fone(telefone);
  codigo text;
  nm text;
  atual text := '';
  cli record;
begin
  if not public.is_admin() then raise exception 'Entre no painel ADM.'; end if;
  if length(fone) < 10 or length(fone) > 11 then raise exception 'Telefone inválido.'; end if;
  codigo := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
  select regexp_replace(trim(nome), '\s+', ' ', 'g') into nm from public.pedidos
    where public.ceg_fone(whatsapp) = fone and trim(nome) <> '' and status <> 'Cancelado'
    group by 1 order by count(*) desc limit 1;
  select * into cli from public.clientes where public.ceg_fone(whatsapp) = fone limit 1;
  if found then
    atual := trim(cli.nome);
    update public.clientes
      set senha_protegida = extensions.crypt(codigo, extensions.gen_salt('bf')), sal = 'bcrypt', trocar_senha = 'SIM',
          nome = case when trim(nome) = '' then coalesce(nm, '') else nome end
      where whatsapp = cli.whatsapp;
  else
    insert into public.clientes (pos, whatsapp, nome, insta_twitter, senha_protegida, sal, criada_em, ultimo_acesso, trocar_senha)
    values ((select coalesce(max(pos), 0) + 1 from public.clientes), fone, coalesce(nm, ''), '',
            extensions.crypt(codigo, extensions.gen_salt('bf')), 'bcrypt',
            to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), '', 'SIM');
  end if;
  delete from public.cliente_sessoes where whatsapp = fone;
  delete from public.cliente_tentativas where whatsapp = fone;
  return json_build_object('ok', true, 'codigo', codigo, 'whatsapp', fone,
    'nome', coalesce(nullif(atual, ''), nm, ''));
end $$;

revoke execute on function public.cliente_entrar(text, text) from public;
revoke execute on function public.cliente_definir_senha(text, text, text) from public;
revoke execute on function public.consulta_cliente(text) from public;
revoke execute on function public.cliente_sair(text) from public;
revoke execute on function public.adm_gerar_codigo(text) from public, anon;
grant execute on function public.cliente_entrar(text, text) to anon, authenticated;
grant execute on function public.cliente_definir_senha(text, text, text) to anon, authenticated;
grant execute on function public.consulta_cliente(text) to anon, authenticated;
grant execute on function public.cliente_sair(text) to anon, authenticated;
grant execute on function public.adm_gerar_codigo(text) to authenticated;

-- A consulta aberta só pelo telefone deixa de existir para o público
revoke execute on function public.consulta_telefone(text) from public, anon;