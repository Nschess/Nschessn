const { supabaseRequest } = require("./_supabase");

module.exports = async (_request, response) => {
  try {
    // profiles is intentionally owner-only under RLS, so an anonymous health
    // request must not use it as a connectivity probe. The public leaderboard
    // read model is the supported anonymous read surface.
    await supabaseRequest("leaderboard_entries?select=public_id&limit=1");
    response.status(200).setHeader("Cache-Control", "no-store").json({ ok: true, service: "supabase", tables: ["leaderboard_entries"] });
  } catch (error) {
    response.status(error?.status || 503).setHeader("Cache-Control", "no-store").json({
      ok: false,
      service: "supabase",
      code: error?.code || "SUPABASE_UNAVAILABLE",
      error: error?.message || "Supabase is unavailable."
    });
  }
};
