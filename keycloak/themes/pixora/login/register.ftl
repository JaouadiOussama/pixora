<#-- Keycloak 26.8.2's keycloak.v2 register.ftl, without captcha and terms (Pixora uses neither), plus
     the "Log in" link, the way out under the email field when the email is already used, and the
     password fields after the email field.
     Keep it in line with Keycloak when the image version changes (keycloak/themes/README.md). -->
<#import "template.ftl" as layout>
<#import "field.ftl" as field>
<#import "user-profile-commons.ftl" as userProfileCommons>
<#import "password-validation.ftl" as validator>
<@layout.registrationLayout displayMessage=messagesPerField.exists('global') displayRequiredFields=true; section>
<!-- template: register.ftl -->

    <#if section = "header">
        <#if messageHeader??>
            ${msg(messageHeader)}
        <#else>
            ${msg("registerTitle")}
        </#if>
    <#elseif section = "form">
        <form id="kc-register-form" class="${properties.kcFormClass!}" action="${url.registrationAction}" method="post" novalidate="novalidate">
            <@userProfileCommons.userProfileFormFields; callback, attribute>
                <#if callback = "afterField">
                    <#-- Field errors are escaped text, so the links can't be part of the message. -->
                    <#if attribute.name == 'email' && messagesPerField.get('email') == msg("emailExistsMessage")>
                        <div id="email-used-help" class="pixora-form-help" aria-live="polite">
                            <a href="${url.loginUrl}">${msg("doLogIn")}</a>
                            <#if realm.resetPasswordAllowed>
                                <a href="${url.loginResetCredentialsUrl}">${msg("pixoraForgotPassword")}</a>
                            </#if>
                        </div>
                    </#if>
                    <#-- Username, email, then the passwords (Keycloak puts them right under the username). -->
                    <#if passwordRequired?? && attribute.name == 'email'>
                        <@field.password name="password" required=true label=msg("password") autocomplete="new-password" />
                        <@field.password name="password-confirm" required=true label=msg("passwordConfirm") autocomplete="new-password" />
                    </#if>
                </#if>
            </@userProfileCommons.userProfileFormFields>

            <div id="kc-form-buttons" class="${properties.kcFormButtonsClass!}">
                <input class="${properties.kcButtonClass!} ${properties.kcButtonPrimaryClass!} ${properties.kcButtonBlockClass!} ${properties.kcButtonLargeClass!}" type="submit" value="${msg("doRegister")}"/>
            </div>

            <div class="${properties.kcFormGroupClass!} pf-v5-c-login__main-footer-band">
                <div id="kc-form-options" class="${properties.kcFormOptionsClass!} pf-v5-c-login__main-footer-band-item">
                    <div class="${properties.kcFormOptionsWrapperClass!}">
                        <span>${msg("pixoraHaveAccount")} <a href="${url.loginUrl}">${msg("doLogIn")}</a></span>
                    </div>
                </div>
            </div>
        </form>

        <@validator.templates/>
        <@validator.script field="password"/>
    </#if>
</@layout.registrationLayout>
