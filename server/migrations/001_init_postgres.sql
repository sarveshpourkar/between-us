-- Between Us: durable storage for rooms, seats and messages (Supabase Postgres).
--
-- The Node backend is the only client of these tables and connects with the
-- service-role key, which bypasses row-level security. There is no Supabase
-- Auth and no browser access: RLS is enabled with NO policies, and all
-- privileges are revoked from the public API roles, so the anon/authenticated
-- keys can read and write nothing.

-- Room codes are never deleted, so a code can never be handed out twice.
create table if not exists public.rooms (
  code        text primary key,
  created_at  timestamptz not null default now()
);

-- One row per seat. client_id is the seat-reclaiming credential; the backend
-- never sends it to the other participant.
create table if not exists public.participants (
  room_code             text not null references public.rooms(code) on delete cascade,
  client_id             text not null,
  name                  text not null,
  last_read_message_id  text,
  connected             boolean not null default true,
  last_seen             bigint,                      -- epoch ms
  joined_at             timestamptz not null default now(),
  primary key (room_code, client_id)
);

create table if not exists public.messages (
  id                    text primary key,            -- existing UUID strings
  room_code             text not null references public.rooms(code) on delete cascade,
  sender_client_id      text not null,
  sender_name           text not null,
  text                  text not null,
  "timestamp"           bigint not null,             -- epoch ms, set by the server
  seq                   bigint generated always as identity,  -- tiebreaker for equal timestamps
  reply_to_message_id   text,
  reply_to_sender_name  text,
  reply_to_text         text,
  edited                boolean not null default false,
  deleted               boolean not null default false
);

-- History: newest-N per room, and stable ordering.
create index if not exists messages_room_ts_idx
  on public.messages (room_code, "timestamp" desc, seq desc);
-- Blanking quotes of a deleted message.
create index if not exists messages_reply_idx
  on public.messages (room_code, reply_to_message_id)
  where reply_to_message_id is not null;

-- Soft delete must be atomic: clear the message, then blank quotes of it.
create or replace function public.soft_delete_message(p_id text, p_room text)
returns void
language sql
security invoker
set search_path = public
as $$
  update public.messages
     set deleted = true,
         text = '',
         reply_to_message_id = null,
         reply_to_sender_name = null,
         reply_to_text = null
   where id = p_id;
  update public.messages
     set reply_to_text = ''
   where reply_to_message_id = p_id and room_code = p_room;
$$;

-- Lock everything down to the backend's service role.
alter table public.rooms         enable row level security;
alter table public.participants  enable row level security;
alter table public.messages      enable row level security;

revoke all on public.rooms         from anon, authenticated;
revoke all on public.participants  from anon, authenticated;
revoke all on public.messages      from anon, authenticated;
revoke execute on function public.soft_delete_message(text, text) from public, anon, authenticated;

grant all on public.rooms         to service_role;
grant all on public.participants  to service_role;
grant all on public.messages      to service_role;
grant execute on function public.soft_delete_message(text, text) to service_role;
