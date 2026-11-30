/**
 * Authentication middleware for LucmatekOS.
 * Redirects unauthenticated users to login and
 * restricts admin-only routes.
 */

function requireAuth(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.redirect("/login");
  }
  if (req.session.user.role === "CLIENT" && req.path.startsWith("/app")) {
    if (req.path === "/app") return res.redirect("/app/catalogs");
    if (!req.path.startsWith("/app/catalogs")) {
      return res.status(403).send("Tu usuario solo tiene acceso a catalogos asignados.");
    }
  }
  // Expose user to template context
  res.locals.user = req.session.user;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.redirect("/login");
  }
  if (req.session.user.role !== "ADMIN") {
    return res.status(403).send("Solo administradores pueden realizar esta accion.");
  }
  res.locals.user = req.session.user;
  next();
}

function canManageServices(user) {
  return ["ADMIN", "LEAD_TECH"].includes(user?.role);
}

function requireServiceManager(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.redirect("/login");
  }
  if (!canManageServices(req.session.user)) {
    return res.status(403).send("Solo administradores o lideres tecnicos pueden editar servicios.");
  }
  res.locals.user = req.session.user;
  next();
}

module.exports = { requireAuth, requireAdmin, requireServiceManager, canManageServices };
