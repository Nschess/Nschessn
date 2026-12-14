const { getSupabaseConfig, getAuthRedirectOrigins, getPublicBackendCapabilities } = require("./_supabase");

module.exports = (_request, response) => {
  try {
    const { url, anonKey } = getSupabaseConfig();
    response.status(200).setHeader("Cache-Control", "no-store").json({
      url,
      anonKey,
      authRedirectOrigins: getAuthRedirectOrigins(),
      backendCapabilities: getPublicBackendCapabilities()
    });
  } catch (error) {
    response.status(503).setHeader("Cache-Control", "no-store").json({
      error: error?.message || "Supabase is unavailable.",
      code: error?.code || "SUPABASE_NOT_CONFIGURED"
    });
  }
};
