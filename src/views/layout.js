/**
 * HTML layout and shared view helpers for LucmatekOS.
 */

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function layout({ title, user, content, flash }) {
  const canManageServices = ["ADMIN", "LEAD_TECH"].includes(user?.role);
  const canUseCatalogs = Boolean(user);
  const catalogLinkLabel = user?.role === "CLIENT" ? "Mi catalogo" : "Catalogos cliente";
  const internalNav = user?.role !== "CLIENT";
  const nav = user
    ? `<aside class="sidebar">
        <div class="brand">Lucmatek<span>OS</span></div>
        <nav>
          ${internalNav ? '<a href="/app">Dashboard</a><a href="/app/clients">Clientes</a><a href="/app/services">Servicios</a><a href="/app/intakes">Ingreso tecnico</a><a href="/app/inventory">Stock tecnico</a>' : ""}
          ${canUseCatalogs ? `<a href="/app/catalogs">${catalogLinkLabel}</a>` : ""}
          ${canManageServices ? '<a href="/app/services/new">Nuevo servicio</a>' : ""}
          ${canManageServices ? '<a href="/app/reports">Informes</a>' : ""}
          ${user.role === "ADMIN" ? '<a href="/app/users">Tecnicos</a><a href="/app/leads">Leads</a><a href="/app/emails">Correos</a>' : ""}
          <form method="post" action="/logout"><button type="submit">Salir (${escapeHtml(user.fullName.split(" ")[0])})</button></form>
        </nav>
      </aside>`
    : "";

  const flashHtml = flash
    ? `<div class="flash flash-${escapeHtml(flash.type)}">${escapeHtml(flash.message)}</div>`
    : "";

  return `<!doctype html>
  <html lang="es">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="description" content="LucmatekOS - Sistema interno de ordenes de servicio, equipos y reportes para Lucmatek">
    <meta name="robots" content="noindex, nofollow">
    <title>${escapeHtml(title)} | LucmatekOS</title>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="/app.css">
  </head>
  <body>
    ${nav}
    <main class="${user ? "shell" : "public-shell"}">${flashHtml}${content}</main>
    <script>
      (() => {
        document.querySelectorAll("[data-other-select]").forEach((select) => {
          const container = document.querySelector(select.dataset.otherSelect);
          const input = container?.querySelector("input, textarea");
          if (!container || !input) return;
          const update = () => {
            const isOther = select.value === "OTHER_CUSTOM";
            container.hidden = !isOther;
            input.disabled = !isOther;
            if (isOther) input.focus();
          };
          select.addEventListener("change", update);
          update();
        });

        document.querySelectorAll("[data-fill-target]").forEach((select) => {
          select.addEventListener("change", () => {
            const target = select.form?.querySelector(select.dataset.fillTarget) || document.querySelector(select.dataset.fillTarget);
            if (!target) return;
            if (!select.value) return;
            target.value = select.value;
            target.dispatchEvent(new Event("input", { bubbles: true }));
          });
        });

        document.querySelectorAll("[data-autofill]").forEach((select) => {
          select.addEventListener("change", () => {
            const option = select.selectedOptions[0];
            if (!option) return;
            Object.entries(option.dataset).forEach(([key, val]) => {
              if (!key.startsWith("field")) return;
              const name = key.replace(/^field/, "").replace(/^[A-Z]/, (char) => char.toLowerCase());
              const field = select.form?.elements[name];
              if (field && val) field.value = val;
            });
          });
        });

        document.addEventListener("click", async (event) => {
          const promptButton = event.target.closest("[data-history-delete-prompt]");
          if (promptButton) {
            const wrap = promptButton.closest("[data-history-delete-wrap]");
            const confirm = wrap?.querySelector(".history-delete-confirm");
            promptButton.hidden = true;
            promptButton.setAttribute("aria-expanded", "true");
            if (confirm) confirm.hidden = false;
            if (confirm) confirm.setAttribute("aria-hidden", "false");
            return;
          }

          const cancelDelete = event.target.closest("[data-history-delete-cancel]");
          if (cancelDelete) {
            const wrap = cancelDelete.closest("[data-history-delete-wrap]");
            const prompt = wrap?.querySelector("[data-history-delete-prompt]");
            const confirm = wrap?.querySelector(".history-delete-confirm");
            if (prompt) prompt.hidden = false;
            if (prompt) prompt.setAttribute("aria-expanded", "false");
            if (confirm) confirm.hidden = true;
            if (confirm) confirm.setAttribute("aria-hidden", "true");
            return;
          }

          const deleteButton = event.target.closest("[data-history-delete]");
          if (deleteButton) {
            event.preventDefault();
            const confirm = deleteButton.closest(".history-delete-confirm");
            if (confirm?.hidden) return;
            const row = deleteButton.closest(".catalog-table-row");
            deleteButton.disabled = true;
            try {
              const response = await fetch(deleteButton.dataset.url, {
                method: "POST",
                headers: {
                  "Accept": "application/json",
                  "Content-Type": "application/json",
                  "X-Requested-With": "fetch"
                },
                body: "{}"
              });
              if (!response.ok) throw new Error("No se pudo borrar el registro.");
              row?.remove();
            } catch (error) {
              deleteButton.disabled = false;
              const wrap = deleteButton.closest("[data-history-delete-wrap]");
              wrap?.querySelector("[data-web-error]")?.remove();
              const message = document.createElement("small");
              message.dataset.webError = "true";
              message.className = "catalog-inline-error";
              message.textContent = "No se pudo borrar. Intenta otra vez.";
              wrap?.appendChild(message);
            }
            return;
          }

          const button = event.target.closest("[data-web-toggle]");
          if (!button) return;
          event.preventDefault();

          const row = button.closest(".catalog-table-row");
          const state = row?.querySelector(".catalog-web-state");
          if (!button || !state || button.disabled) return;

          const scrollX = window.scrollX;
          const scrollY = window.scrollY;
          const previousText = button.querySelector("strong")?.textContent || "";
          row.querySelector("[data-web-error]")?.remove();
          button.disabled = true;
          button.classList.add("is-loading");

          try {
            const response = await fetch(button.dataset.url, {
              method: "POST",
              headers: {
                "Accept": "application/json",
                "Content-Type": "application/json",
                "X-Requested-With": "fetch"
              },
              body: "{}"
            });
            if (!response.ok) throw new Error("No se pudo marcar el estado web.");
            const data = await response.json();
            const webKey = button.dataset.webKey;
            const relatedForms = webKey
              ? Array.from(document.querySelectorAll('[data-web-key="' + webKey + '"]'))
              : [button];

            relatedForms.forEach((relatedButton) => {
              const relatedRow = relatedButton.closest(".catalog-table-row");
              const relatedState = relatedRow?.querySelector(".catalog-web-state");
              relatedRow?.querySelector("[data-web-error]")?.remove();
              if (!relatedButton || !relatedState || !relatedRow) return;
              relatedState.classList.toggle("ok", data.stateClass === "ok");
              relatedState.classList.toggle("pending", data.stateClass === "pending");
              relatedState.textContent = data.stateText;
              relatedButton.classList.toggle("ok", data.stateClass === "ok");
              relatedButton.classList.toggle("pending", data.stateClass === "pending");
              relatedButton.title = data.buttonTitle;
              relatedButton.querySelector("span").textContent = data.buttonStateText;
              relatedButton.querySelector("strong").textContent = data.buttonActionText;
              relatedRow.classList.add("web-updated");
              setTimeout(() => relatedRow.classList.remove("web-updated"), 900);
            });
            window.scrollTo(scrollX, scrollY);
          } catch (error) {
            button.querySelector("strong").textContent = previousText || "Reintentar";
            const message = document.createElement("small");
            message.dataset.webError = "true";
            message.className = "catalog-inline-error";
            message.textContent = "No se pudo actualizar. Revisa conexion y vuelve a intentar.";
            button.insertAdjacentElement("afterend", message);
            window.scrollTo(scrollX, scrollY);
          } finally {
            button.disabled = false;
            button.classList.remove("is-loading");
          }
        });
      })();
    </script>
  </body>
  </html>`;
}

function statusBadge(status) {
  const labels = {
    SCHEDULED: "Programado",
    IN_PROGRESS: "En progreso",
    COMPLETED: "Finalizado",
    CANCELLED: "Cancelado"
  };
  const label = labels[status] || status;
  return `<span class="badge badge-${escapeHtml(status).toLowerCase()}">${escapeHtml(label)}</span>`;
}

module.exports = { layout, escapeHtml, statusBadge };
