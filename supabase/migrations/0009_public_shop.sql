-- Phase 2: public shop page (opt-in per shop)
alter table businesses add column public_shop_enabled boolean not null default false;
