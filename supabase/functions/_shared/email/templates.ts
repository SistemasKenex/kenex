// Transactional email templates (invitation and password reset). Email-client safe: tables, inline CSS,
// 600 px, no JS, no required remote fonts (DM Sans if installed, then Arial/Helvetica), dark mode hints,
// hidden preheader. Every template returns subject + html + plain text. Texts in Spanish (tuteo).

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

export interface InviteEmailData {
  fullName: string | null;
  email: string;
  inviterName: string | null;
  roleLabel: string; // "Asesor"
  countryLabel: string; // "Venezuela" | "Todos los países"
  actionUrl: string;
  ttlLabel: string; // "1 hora"
  existingAccount?: boolean; // the person already had a Kenex account (link type recovery)
}

export interface ResetEmailData {
  fullName: string | null;
  requestedBy: string | null; // admin who sent it (null = the person asked for it)
  actionUrl: string;
  ttlLabel: string;
}

const FONT = "'DM Sans', Arial, Helvetica, sans-serif";
const C = {
  canvas: "#F2F2F2",
  surface: "#FFFFFF",
  text: "#1A1A1A",
  text2: "#52525B",
  text3: "#6B6B74",
  line: "#E4E4E7",
  well: "#F5F5F7",
  p50: "#EFF2FF",
  p600: "#3442C7",
  p700: "#2934A3",
  band: "#222A85",
  bandAccent: "#AFC0FF",
};

export const ROLE_LABEL_ES: Record<string, string> = {
  admin: "Administrador",
  supervisor: "Supervisor",
  agent: "Asesor",
  campaigns: "Campañas",
};

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function firstName(full: string | null): string | null {
  const t = (full ?? "").trim();
  return t ? t.split(/\s+/)[0] : null;
}

/** Breaks a long URL into a version with zero-width break opportunities, for the visible fallback link. */
function breakableUrl(url: string): string {
  return url.split(/(?<=[/&?=])/).map(escapeHtml).join("<wbr>");
}

interface LayoutParts {
  title: string;
  preheader: string;
  greeting: string;
  intro: string; // HTML (already escaped)
  detailRows?: [string, string][]; // label, value (plain)
  ctaLabel: string;
  actionUrl: string;
  validity: string; // HTML
  security: string; // HTML
}

function layout(p: LayoutParts): string {
  const details = (p.detailRows ?? []).map(([k, v], i) => `
                <tr>
                  <td class="k-muted" style="padding:${i ? "10px" : "0"} 0 0 0;font-family:${FONT};font-size:12px;line-height:16px;color:${C.text3};text-transform:uppercase;letter-spacing:0.06em;font-weight:600;">${escapeHtml(k)}</td>
                </tr>
                <tr>
                  <td class="k-text" style="padding:2px 0 0 0;font-family:${FONT};font-size:15px;line-height:22px;color:${C.text};font-weight:600;">${escapeHtml(v)}</td>
                </tr>`).join("");

  return `<!DOCTYPE html>
<html lang="es" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(p.title)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
<style>
  :root { color-scheme: light dark; supported-color-schemes: light dark; }
  body { margin:0 !important; padding:0 !important; width:100% !important; }
  table { border-collapse:collapse; mso-table-lspace:0pt; mso-table-rspace:0pt; }
  img { border:0; line-height:100%; outline:none; text-decoration:none; }
  a { text-decoration:none; }
  @media screen and (max-width:620px) {
    .k-container { width:100% !important; }
    .k-px { padding-left:24px !important; padding-right:24px !important; }
    .k-h1 { font-size:24px !important; line-height:30px !important; }
    .k-btn a { display:block !important; }
  }
  @media (prefers-color-scheme: dark) {
    .k-canvas { background-color:#0E0E10 !important; }
    .k-card { background-color:#18181B !important; border-color:#2A2A2E !important; }
    .k-text, .k-h1 { color:#F4F4F5 !important; }
    .k-muted { color:#A1A1AA !important; }
    .k-well { background-color:#222226 !important; border-color:#2A2A2E !important; }
    .k-link { color:#A3AEFF !important; }
    .k-rule { border-color:#2A2A2E !important; }
  }
  [data-ogsc] .k-canvas { background-color:#0E0E10 !important; }
  [data-ogsc] .k-card { background-color:#18181B !important; }
  [data-ogsc] .k-text, [data-ogsc] .k-h1 { color:#F4F4F5 !important; }
  [data-ogsc] .k-muted { color:#A1A1AA !important; }
  [data-ogsc] .k-well { background-color:#222226 !important; }
  [data-ogsc] .k-link { color:#A3AEFF !important; }
</style>
</head>
<body class="k-canvas" style="margin:0;padding:0;background-color:${C.canvas};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(p.preheader)}&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="k-canvas" style="background-color:${C.canvas};">
  <tr>
    <td align="center" style="padding:32px 12px 40px 12px;">
      <!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="k-container" style="width:600px;max-width:600px;">
        <!-- Header band -->
        <tr>
          <td class="k-px" bgcolor="${C.band}" style="background-color:${C.band};background-image:linear-gradient(160deg,#1B2160 0%,#2A35A8 60%,#3442C7 100%);border-radius:16px 16px 0 0;padding:26px 40px 24px 40px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td style="font-family:${FONT};font-size:28px;line-height:30px;font-weight:800;letter-spacing:-1.2px;color:#FFFFFF;">ken<span style="color:${C.bandAccent};">e</span>x</td>
                <td style="padding-left:10px;font-family:${FONT};font-size:11px;line-height:30px;font-weight:700;letter-spacing:2px;color:#D9DEFF;vertical-align:bottom;">SERVICE</td>
              </tr>
            </table>
          </td>
        </tr>
        <!-- Card -->
        <tr>
          <td class="k-card k-px" bgcolor="${C.surface}" style="background-color:${C.surface};border:1px solid ${C.line};border-top:0;border-radius:0 0 16px 16px;padding:36px 40px 32px 40px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td class="k-h1" style="font-family:${FONT};font-size:26px;line-height:32px;font-weight:700;letter-spacing:-0.5px;color:${C.text};">${escapeHtml(p.greeting)}</td>
              </tr>
              <tr>
                <td class="k-text" style="padding-top:14px;font-family:${FONT};font-size:16px;line-height:25px;color:${C.text};">${p.intro}</td>
              </tr>
              ${details ? `<tr>
                <td style="padding-top:22px;">
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="k-well" style="background-color:${C.well};border:1px solid ${C.line};border-radius:12px;">
                    <tr>
                      <td style="padding:16px 20px;">
                        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${details}
                        </table>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>` : ""}
              <!-- Button -->
              <tr>
                <td class="k-btn" align="left" style="padding-top:28px;">
                  <!--[if mso]>
                  <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${escapeHtml(p.actionUrl)}" style="height:52px;v-text-anchor:middle;width:280px;" arcsize="50%" stroke="f" fillcolor="${C.p600}">
                    <w:anchorlock/>
                    <center style="color:#ffffff;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;">${escapeHtml(p.ctaLabel)}</center>
                  </v:roundrect>
                  <![endif]-->
                  <!--[if !mso]><!-->
                  <a href="${escapeHtml(p.actionUrl)}" target="_blank" style="display:inline-block;background-color:${C.p600};color:#FFFFFF;font-family:${FONT};font-size:16px;line-height:20px;font-weight:700;text-align:center;text-decoration:none;padding:16px 36px;border-radius:999px;mso-hide:all;">${escapeHtml(p.ctaLabel)}</a>
                  <!--<![endif]-->
                </td>
              </tr>
              <tr>
                <td class="k-muted" style="padding-top:16px;font-family:${FONT};font-size:13px;line-height:20px;color:${C.text3};">${p.validity}</td>
              </tr>
              <!-- Fallback link -->
              <tr>
                <td style="padding-top:22px;">
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="k-rule" style="border-top:1px solid ${C.line};">
                    <tr>
                      <td class="k-muted" style="padding-top:18px;font-family:${FONT};font-size:13px;line-height:20px;color:${C.text3};">¿El botón no funciona? Copia y pega este enlace en tu navegador:</td>
                    </tr>
                    <tr>
                      <td style="padding-top:6px;font-family:${FONT};font-size:12px;line-height:18px;word-break:break-all;"><a class="k-link" href="${escapeHtml(p.actionUrl)}" target="_blank" style="color:${C.p600};text-decoration:underline;">${breakableUrl(p.actionUrl)}</a></td>
                    </tr>
                  </table>
                </td>
              </tr>
              <!-- Security -->
              <tr>
                <td style="padding-top:22px;">
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="k-well" style="background-color:${C.p50};border-radius:12px;">
                    <tr>
                      <td class="k-text" style="padding:14px 18px;font-family:${FONT};font-size:13px;line-height:20px;color:${C.text2};">${p.security}</td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <!-- Footer -->
        <tr>
          <td class="k-px" style="padding:22px 40px 0 40px;" align="center">
            <p class="k-muted" style="margin:0;font-family:${FONT};font-size:12px;line-height:18px;color:${C.text3};">Kenex Service · plataforma de atención de Kenex Trading</p>
            <p class="k-muted" style="margin:6px 0 0 0;font-family:${FONT};font-size:12px;line-height:18px;color:${C.text3};">Este es un correo automático: no hace falta responderlo.</p>
          </td>
        </tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td>
  </tr>
</table>
</body>
</html>`;
}

export function inviteEmail(d: InviteEmailData): EmailContent {
  const name = firstName(d.fullName);
  const inviter = (d.inviterName ?? "").trim();
  const greeting = name ? `Hola, ${name}` : "Hola";
  const who = inviter ? `<b>${escapeHtml(inviter)}</b> te invitó` : "Te invitaron";
  const intro = d.existingAccount
    ? `${who} a sumarte a un nuevo espacio en <b>Kenex Service</b>, la plataforma donde el equipo atiende a los clientes de Cubitt y Casio por WhatsApp, Instagram y el chat web. Ya tienes una cuenta con este correo: confirma tu acceso y, si quieres, define una contraseña nueva.`
    : `${who} a <b>Kenex Service</b>, la plataforma donde el equipo atiende a los clientes de Cubitt y Casio por WhatsApp, Instagram y el chat web. Para entrar, crea tu contraseña.`;
  const subject = inviter ? `${inviter} te invitó a Kenex Service` : "Te invitaron a Kenex Service";
  const ctaLabel = d.existingAccount ? "Confirmar mi acceso" : "Crear mi contraseña";
  const preheader = `Tu acceso como ${d.roleLabel} · ${d.countryLabel}. El enlace vence en ${d.ttlLabel}.`;
  const html = layout({
    title: subject,
    preheader,
    greeting,
    intro,
    detailRows: [["Tu rol", `${d.roleLabel} · ${d.countryLabel}`], ["Tu usuario", d.email]],
    ctaLabel,
    actionUrl: d.actionUrl,
    validity: `El enlace sirve una sola vez y vence en <b>${escapeHtml(d.ttlLabel)}</b>. Si se vence, pídele a quien te invitó que te lo reenvíe desde Kenex.`,
    security: `<b>¿No esperabas este correo?</b> Ignóralo: sin ese paso no se activa ningún acceso. Kenex nunca te pedirá tu contraseña por correo, chat ni teléfono.`,
  });
  const text = [
    `${greeting}:`,
    "",
    `${inviter ? `${inviter} te invitó` : "Te invitaron"} a Kenex Service, la plataforma donde el equipo atiende a los clientes de Cubitt y Casio por WhatsApp, Instagram y el chat web.`,
    "",
    `Tu rol: ${d.roleLabel} · ${d.countryLabel}`,
    `Tu usuario: ${d.email}`,
    "",
    `${ctaLabel}:`,
    d.actionUrl,
    "",
    `El enlace sirve una sola vez y vence en ${d.ttlLabel}. Si se vence, pídele a quien te invitó que te lo reenvíe desde Kenex.`,
    "",
    "¿No esperabas este correo? Ignóralo: sin ese paso no se activa ningún acceso. Kenex nunca te pedirá tu contraseña por correo, chat ni teléfono.",
    "",
    "Kenex Service · plataforma de atención de Kenex Trading",
  ].join("\n");
  return { subject, html, text };
}

export function resetEmail(d: ResetEmailData): EmailContent {
  const name = firstName(d.fullName);
  const greeting = name ? `Hola, ${name}` : "Hola";
  const by = (d.requestedBy ?? "").trim();
  const intro = by
    ? `<b>${escapeHtml(by)}</b> te envió un enlace para que vuelvas a entrar a <b>Kenex Service</b>. Con él defines una contraseña nueva; la anterior deja de servir cuando la cambies.`
    : `Recibimos una solicitud para restablecer tu contraseña de <b>Kenex Service</b>. Con este enlace defines una nueva; la anterior deja de servir cuando la cambies.`;
  const subject = "Restablece tu contraseña de Kenex Service";
  const html = layout({
    title: subject,
    preheader: `Define una contraseña nueva. El enlace vence en ${d.ttlLabel}.`,
    greeting,
    intro,
    ctaLabel: "Crear contraseña nueva",
    actionUrl: d.actionUrl,
    validity: `El enlace sirve una sola vez y vence en <b>${escapeHtml(d.ttlLabel)}</b>.`,
    security: `<b>¿No pediste este cambio?</b> Ignora este correo: tu contraseña actual sigue igual. Kenex nunca te pedirá tu contraseña por correo, chat ni teléfono.`,
  });
  const text = [
    `${greeting}:`,
    "",
    by
      ? `${by} te envió un enlace para que vuelvas a entrar a Kenex Service. Con él defines una contraseña nueva; la anterior deja de servir cuando la cambies.`
      : "Recibimos una solicitud para restablecer tu contraseña de Kenex Service. Con este enlace defines una nueva; la anterior deja de servir cuando la cambies.",
    "",
    "Crear contraseña nueva:",
    d.actionUrl,
    "",
    `El enlace sirve una sola vez y vence en ${d.ttlLabel}.`,
    "",
    "¿No pediste este cambio? Ignora este correo: tu contraseña actual sigue igual. Kenex nunca te pedirá tu contraseña por correo, chat ni teléfono.",
    "",
    "Kenex Service · plataforma de atención de Kenex Trading",
  ].join("\n");
  return { subject, html, text };
}
