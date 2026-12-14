<#-- Keycloak 26.8.2's base error.ftl, plus a way to ask for a new reset link under the "link used" and
     "link expired" messages. Keycloak gives this page no login to go back to when the link is opened in
     another browser, so the way out is its reset-credentials entry for the client.
     Keep it in line with Keycloak when the image version changes (keycloak/themes/README.md). -->
<#import "template.ftl" as layout>
<@layout.registrationLayout displayMessage=false; section>
    <#if section = "header">
        ${kcSanitize(msg("errorTitle"))?no_esc}
    <#elseif section = "form">
        <div id="kc-error-message">
            <#-- A used reset link ends here with expiredActionMessage, which also covers other expired pages. -->
            <#if message.summary == msg("expiredActionMessage")>
                <p class="instruction">${msg("pixoraLinkNoLongerValid")}</p>
            <#else>
                <p class="instruction">${kcSanitize(message.summary)?no_esc}</p>
            </#if>
            <#if traceId??>
                <p class="instruction" id="traceId">${msg("traceIdSupportMessage", traceId)}</p>
            </#if>
            <#-- The message is escaped text, so the link can't be part of it. -->
            <#if realm.resetPasswordAllowed && (message.summary == msg("expiredActionMessage") || message.summary == msg("expiredActionTokenNoSessionMessage"))>
                <p><a id="pixora-new-reset-link" class="${properties.kcButtonPrimaryClass!} ${properties.kcButtonBlockClass!}" href="${url.loginResetCredentialsUrl}">${msg("pixoraAskForNewLink")}</a></p>
            </#if>
            <#if skipLink??>
            <#else>
                <#if client?? && client.baseUrl?has_content>
                    <p><a id="backToApplication" href="${client.baseUrl}">${msg("backToApplication")}</a></p>
                </#if>
            </#if>
        </div>
    </#if>
</@layout.registrationLayout>
