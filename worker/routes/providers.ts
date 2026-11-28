import { Hono } from "hono";
import { isOwner } from "../env";
import { getProvider, importServices, listRemote, smm, type Provider } from "../providers";
import { type AppEnv, err } from "./app";

export const providers = new Hono<AppEnv>();
providers.use("*", async (c, next) => (isOwner(c.env, c.get("settings"), c.get("user").id) ? next() : err(c, 403, "FORBIDDEN")));

const mask = (p: Provider) => ({ ...p, api_key: p.api_key.slice(0, 4) + "••••" });

providers.get("/providers", async (c) => c.json({ items: (await c.env.DB.prepare("SELECT * FROM providers ORDER BY id").all<Provider>()).results.map(mask) }));

providers.post("/providers", async (c) => {
  const b = await c.req.json<{ name: string; api_url: string; api_key: string; usd_rate?: number }>().catch(() => null);
  if (!b?.name || !b.api_url || !b.api_key) return err(c, 400, "BAD_REQUEST");
  try { await smm({ api_url: b.api_url, api_key: b.api_key }, "balance"); } catch (e) { return err(c, 400, "PROVIDER_REJECTED"); }
  const r = await c.env.DB.prepare("INSERT INTO providers (name, api_url, api_key, usd_rate, created_at) VALUES (?1,?2,?3,?4,?5)").bind(b.name.slice(0, 60), b.api_url, b.api_key, b.usd_rate || 1, Date.now()).run();
  return c.json({ ok: true, id: r.meta.last_row_id });
});


providers.put("/providers/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const current = await getProvider(c.env, id);
  if (!current) return err(c, 404, "NOT_FOUND");
  const b = await c.req.json<{ name?: string; api_url?: string; api_key?: string; usd_rate?: number; enabled?: boolean }>().catch(() => null);
  if (!b) return err(c, 400, "BAD_REQUEST");
  const next = { ...current, ...b };
  const credentialsChanged = (b.api_url !== undefined && b.api_url !== current.api_url) || (b.api_key !== undefined && b.api_key !== current.api_key);
  if (credentialsChanged) {
    const active = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE provider_id = ?1 AND status IN ('submitting','pending','processing','in_progress')").bind(id).first<{n:number}>();
    if ((active?.n ?? 0) > 0) return err(c, 409, "PROVIDER_HAS_OPEN_ORDERS", { count: active?.n });
    try { await smm({ api_url: next.api_url, api_key: next.api_key }, "balance"); }
    catch { return err(c, 400, "PROVIDER_REJECTED"); }
  }
  if (b.usd_rate !== undefined && (!Number.isFinite(b.usd_rate) || b.usd_rate <= 0)) return err(c, 400, "BAD_REQUEST");
  await c.env.DB.prepare("UPDATE providers SET name=?1,api_url=?2,api_key=?3,usd_rate=?4,enabled=?5 WHERE id=?6")
    .bind((next.name || current.name).slice(0,60), next.api_url || current.api_url, next.api_key || current.api_key, next.usd_rate || current.usd_rate, b.enabled === undefined ? current.enabled : +b.enabled, id).run();
  return c.json({ ok: true });
});

providers.delete("/providers/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const active = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE provider_id = ?1 AND status IN ('submitting','pending','processing','in_progress')").bind(id).first<{n:number}>();
  if ((active?.n ?? 0) > 0) return err(c, 409, "PROVIDER_HAS_OPEN_ORDERS", { count: active?.n });
  await c.env.DB.prepare("UPDATE services SET enabled = 0 WHERE provider_id = ?1").bind(id).run();
  await c.env.DB.prepare("DELETE FROM providers WHERE id = ?1").bind(id).run();
  return c.json({ ok: true });
});

/** Categories (with counts and cheapest rate) of one provider, to pick from before importing. */
providers.get("/providers/:id/catalog", async (c) => {
  const p = await getProvider(c.env, Number(c.req.param("id")));
  if (!p) return err(c, 404, "NOT_FOUND");
  const q = (c.req.query("category") ?? "").toLowerCase();
  const all = await listRemote(p);
  const cats = new Map<string, number>();
  for (const s of all) cats.set(s.category, (cats.get(s.category) ?? 0) + 1);
  const services = q ? all.filter((s) => s.category.toLowerCase() === q).slice(0, 500) : [];
  return c.json({ categories: [...cats].map(([name, count]) => ({ name, count })), services });
});

providers.post("/providers/:id/import", async (c) => {
  const p = await getProvider(c.env, Number(c.req.param("id")));
  const b = await c.req.json<{ ids: (string | number)[]; platform: string }>().catch(() => null);
  if (!p || !p.enabled || !b?.ids?.length) return err(c, 400, "BAD_REQUEST");
  return c.json({ ok: true, imported: await importServices(c.env, p, b.ids.slice(0, 500), b.platform || "other") });
});

providers.put("/icons/service/:id", async (c) => {
  const b = await c.req.json<{ icon: string }>().catch(() => null);
  await c.env.DB.prepare("UPDATE services SET icon = ?1 WHERE id = ?2").bind((b?.icon ?? "").slice(0, 300), Number(c.req.param("id"))).run();
  return c.json({ ok: true });
});

providers.put("/icons/category", async (c) => {
  const b = await c.req.json<{ platform: string; category: string; icon: string }>().catch(() => null);
  if (!b) return err(c, 400, "BAD_REQUEST");
  await c.env.DB.prepare("INSERT INTO category_icons (platform, category, icon) VALUES (?1,?2,?3) ON CONFLICT DO UPDATE SET icon = excluded.icon").bind(b.platform, b.category, b.icon.slice(0, 300)).run();
  return c.json({ ok: true });
});

providers.get("/currencies", async (c) => c.json({ items: (await c.env.DB.prepare("SELECT * FROM currencies WHERE code IN ('USD','INR','NPR') ORDER BY code").all()).results }));
providers.put("/currencies/:code", async (c) => {
  const b = await c.req.json<{ per_usd?: number; enabled?: boolean }>().catch(() => null);
  if (!b || (b.per_usd !== undefined && (!Number.isFinite(b.per_usd) || b.per_usd <= 0))) return err(c, 400, "BAD_REQUEST");
  await c.env.DB.prepare("UPDATE currencies SET per_usd = COALESCE(?1, per_usd), enabled = COALESCE(?2, enabled) WHERE code = ?3").bind(b.per_usd ?? null, b.enabled === undefined ? null : +b.enabled, c.req.param("code")).run();
  return c.json({ ok: true });
});

providers.get("/payment-methods", async (c) => c.json({ items: (await c.env.DB.prepare("SELECT id,name,kind,currency,details,min_amount,max_amount,fee_pct,fee_enabled,fee_amount,bonus_enabled,bonus_amount,qr_image,icon,enabled,sort FROM payment_methods WHERE kind='manual' ORDER BY sort").all()).results }));
providers.post("/payment-methods", async (c) => {
  const b = await c.req.json<Record<string, any>>().catch(() => null);
  if (!b || typeof b.id !== "string" || !/^[a-z0-9_-]{2,40}$/.test(b.id) || typeof b.name !== "string" || !b.name.trim() || !["manual"].includes(b.kind ?? "manual")) return err(c,400,"BAD_REQUEST");
  if (!["INR","NPR","USD"].includes(b.currency)) return err(c,400,"INVALID_CURRENCY");
  await c.env.DB.prepare("INSERT INTO payment_methods(id,name,kind,currency,details,min_amount,max_amount,fee_enabled,fee_amount,bonus_enabled,bonus_amount,qr_image,icon,enabled,sort) VALUES(?1,?2,'manual',?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)")
    .bind(b.id,b.name.slice(0,60),b.currency,String(b.details??"").slice(0,3000),Math.max(0,Number(b.min_amount)||0),Math.max(0,Number(b.max_amount)||0),b.fee_enabled?1:0,Math.max(0,Number(b.fee_amount)||0),b.bonus_enabled?1:0,Math.max(0,Number(b.bonus_amount)||0),typeof b.qr_image==="string"?b.qr_image.slice(0,1500000):null,String(b.icon??"💳").slice(0,20),b.enabled?1:0,Number(b.sort)||100).run();
  return c.json({ok:true});
});
providers.delete("/payment-methods/:id", async (c) => {
  await c.env.DB.prepare("UPDATE payment_methods SET enabled=0 WHERE id=?1").bind(c.req.param("id")).run();
  return c.json({ok:true});
});
providers.put("/payment-methods/:id", async (c) => {
  const b = await c.req.json<Record<string, any>>().catch(() => null);
  if (!b || (b.currency !== undefined && !["INR","NPR","USD"].includes(b.currency)) || (b.min_amount !== undefined && (!Number.isFinite(b.min_amount) || b.min_amount < 0)) || (b.max_amount !== undefined && (!Number.isFinite(b.max_amount) || b.max_amount < 0)) || (b.fee_amount !== undefined && (!Number.isFinite(b.fee_amount) || b.fee_amount < 0)) || (b.bonus_amount !== undefined && (!Number.isFinite(b.bonus_amount) || b.bonus_amount < 0))) return err(c, 400, "BAD_REQUEST");
  await c.env.DB.prepare("UPDATE payment_methods SET name=COALESCE(?1,name), details=COALESCE(?2,details), currency=COALESCE(?3,currency), min_amount=COALESCE(?4,min_amount), fee_pct=COALESCE(?5,fee_pct), icon=COALESCE(?6,icon), enabled=COALESCE(?7,enabled), api_url=COALESCE(?8,api_url), api_key=COALESCE(?9,api_key), max_amount=COALESCE(?10,max_amount), fee_enabled=COALESCE(?11,fee_enabled), fee_amount=COALESCE(?12,fee_amount), bonus_enabled=COALESCE(?13,bonus_enabled), bonus_amount=COALESCE(?14,bonus_amount), qr_image=COALESCE(?15,qr_image) WHERE id=?16")
    .bind(b.name ?? null, b.details ?? null, b.currency ?? null, b.min_amount ?? null, b.fee_pct ?? null, b.icon ?? null, b.enabled === undefined ? null : +b.enabled, b.api_url ?? null, b.api_key ?? null, b.max_amount ?? null, b.fee_enabled === undefined ? null : +b.fee_enabled, b.fee_amount ?? null, b.bonus_enabled === undefined ? null : +b.bonus_enabled, b.bonus_amount ?? null, b.qr_image ?? null, c.req.param("id")).run();
  return c.json({ ok: true });
});
