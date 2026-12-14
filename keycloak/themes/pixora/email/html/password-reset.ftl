<#import "template.ftl" as layout>
<@layout.emailLayout>
<#-- Everything is inline and the logo is HTML and CSS: mail apps block remote content, SVG and data URIs. -->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f5f3ff;padding:32px 16px;">
  <tr>
    <td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;background-color:#ffffff;border-radius:8px;padding:32px;font-family:Inter,'Segoe UI',Helvetica,Arial,sans-serif;color:#1f1b2e;">
        <tr>
          <td style="padding-bottom:24px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td width="32" height="32" align="center" style="background-color:#6d28d9;color:#ffffff;border-radius:6px;font-size:18px;font-weight:700;line-height:32px;">P</td>
                <td style="padding-left:10px;font-size:22px;font-weight:700;color:#1f1b2e;">Pixora</td>
              </tr>
            </table>
          </td>
        </tr>
        <tr><td style="font-size:20px;font-weight:700;padding-bottom:12px;">${msg("pixoraResetGreeting")}</td></tr>
        <tr><td style="font-size:16px;line-height:24px;padding-bottom:24px;">${msg("pixoraResetIntro")}</td></tr>
        <tr>
          <td style="padding-bottom:24px;">
            <a href="${link}" style="display:inline-block;background-color:#6d28d9;color:#ffffff;text-decoration:none;font-size:16px;font-weight:700;padding:12px 24px;border-radius:6px;">${msg("pixoraResetButton")}</a>
          </td>
        </tr>
        <tr><td style="font-size:14px;line-height:20px;color:#5b5670;padding-bottom:4px;">${msg("pixoraResetLinkHelp")}</td></tr>
        <tr><td style="font-size:14px;line-height:20px;padding-bottom:24px;word-break:break-all;"><a href="${link}" style="color:#6d28d9;">${link}</a></td></tr>
        <tr><td style="font-size:14px;line-height:20px;color:#5b5670;padding-bottom:8px;">${msg("pixoraResetExpiry", linkExpirationFormatter(linkExpiration))}</td></tr>
        <tr><td style="font-size:14px;line-height:20px;color:#5b5670;">${msg("pixoraResetIgnore")}</td></tr>
      </table>
    </td>
  </tr>
</table>
</@layout.emailLayout>
