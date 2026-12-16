# Keycloak themes

`pixora/login/` is the login theme of the `pixora` realm (`loginTheme` in [pixora-realm.json](../pixora-realm.json)). It extends Keycloak's default login theme (`keycloak.v2`) and overrides the registration page and the forgot-password pages, so the login form behaves exactly like Keycloak's: a wrong password and an unknown user both show "Invalid username or password.", the username is kept and the password field is emptied ([authentication.md](../../docs/authentication.md#3-login)).

| File                                    | What it does                                                                                              |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `login/theme.properties`                | Parent theme and stylesheets                                                                              |
| `login/register.ftl`                    | The sign-up page (a copy of Keycloak's, see below)                                                        |
| `login/login-update-password.ftl`       | The new-password page, with no "Sign out from other devices" box                                          |
| `login/error.ftl`                       | The error page, with "Ask for a new link" under a used or expired reset link                              |
| `login/messages/messages_en.properties` | The page title, the "Log in" and "Sign up" texts, the sign-up rule messages and the forgot-password texts |
| `login/resources/css/pixora.css`        | The palette (CSS custom properties) and the look of the card, buttons and links                           |
| `login/resources/img/logo.svg`          | The wordmark                                                                                              |

## The password-reset email

`pixora/email/` is the email theme (`emailTheme` in the realm file). It extends Keycloak's `keycloak` email theme and overrides only the password-reset email, so every other email keeps Keycloak's template and text. Everything is in English.

| File                                    | What it does                                                                             |
| --------------------------------------- | ---------------------------------------------------------------------------------------- |
| `email/theme.properties`                | Parent theme                                                                             |
| `email/messages/messages_en.properties` | The subject ("Reset your Pixora password") and the texts of both parts                   |
| `email/html/password-reset.ftl`         | The HTML part: name and logo, a **Reset password** button, the link, expiry, ignore line |
| `email/text/password-reset.ftl`         | The plain-text part, with the same link, expiry and ignore line                          |

The HTML part uses table layout and inline styles with the palette below, and loads nothing from outside: mail apps block remote content, and Gmail and Outlook block SVG and data URIs, so the logo is the white "P" on a purple square next to the name, written in HTML and CSS. The sender name "Pixora" and the 30-minute lifespan come from the realm (`smtpServer`, `actionTokenGeneratedByUserLifespan.reset-credentials`), not from the theme. Like `loginTheme`, `emailTheme` only applies to a new realm import. `compose/smoke.sh` checks the subject, both parts and that the HTML loads nothing remote.

## The Pixora brand

The palette and the logo are defined here and nowhere else. pixora-web copies these values, so change them in both places together.

| Custom property          | Value                                             | Use                                   |
| ------------------------ | ------------------------------------------------- | ------------------------------------- |
| `--pixora-primary`       | `#6d28d9`                                         | Buttons, links, focus ring, logo mark |
| `--pixora-primary-hover` | `#5b21b6`                                         | Hover and active state of the primary |
| `--pixora-ink`           | `#1f1b2e`                                         | Text and wordmark                     |
| `--pixora-muted`         | `#5b5670`                                         | Secondary text                        |
| `--pixora-surface`       | `#ffffff`                                         | Cards                                 |
| `--pixora-background`    | `#f5f3ff`                                         | Page background                       |
| `--pixora-border`        | `#8a84a3`                                         | Input borders                         |
| `--pixora-error`         | `#b42318`                                         | Error messages                        |
| `--pixora-font`          | `Inter, "Segoe UI", Helvetica, Arial, sans-serif` | All text                              |

White text on `--pixora-primary` has a contrast of 7.1:1 and `--pixora-error` on white is above 6:1, so both meet WCAG AA (4.5:1).

## The sign-up page

`login/register.ftl` is Keycloak 26.8.2's `keycloak.v2` registration template without the captcha and terms blocks (Pixora uses neither), with three changes: the password fields come after the email field, an "Already have an account? Log in" link, and under the email field the **Log in** and **Forgot password?** links when the error is "This email is already used." (the second only if `realm.resetPasswordAllowed`). Keycloak escapes field errors, so the links can't be part of the message; the template compares the error with the `emailExistsMessage` text.

When the Keycloak image in [compose.yaml](../../compose/compose.yaml) changes, compare this file with the new `theme/keycloak.v2/login/register.ftl` in the `keycloak-themes` jar and carry over its changes.

The rule messages override Keycloak's keys: `error-invalid-length` (username length, the only field with a minimum and a maximum), `pixoraUsernameCharacters` (set as the `error-message` of the username pattern in the realm), `usernameExistsMessage`, `emailExistsMessage`, `invalidEmailMessage` and `error-invalid-email`, `invalidPasswordMinLengthMessage`, `invalidPasswordNotUsernameMessage` and `invalidPasswordConfirmMessage`.

## The forgot-password pages

The request form is Keycloak's own `login-reset-password.ftl`; only its texts change ("Forgot your password?", "Back to log in"). The confirmation is Keycloak's `emailSentMessage`, shown on the login page, and says the same for a known and an unknown account. The other pages:

- `login/login-update-password.ftl` is Keycloak 26.8.2's page with the "Sign out from other devices" checkbox replaced by `<input type="hidden" name="logout-sessions" value="on">`. Keycloak shows the box unchecked and keeps the other sessions then, so a reset would leave an attacker who already has a session logged in (threat model R10). The rule messages are the sign-up ones (`invalidPasswordMinLengthMessage`, and `notMatchPasswordMessage` for the two fields).
- `login/error.ftl` is Keycloak's page plus an **Ask for a new link** button under the two messages Keycloak sends for a link that was used (`expiredActionMessage`, shown there as `pixoraLinkNoLongerValid`) or has expired with no login in progress in this browser (`expiredActionTokenNoSessionMessage`). The button goes to `url.loginResetCredentialsUrl`, Keycloak's reset entry for `pixora-bff`, which works from a browser with no cookies. With a login in progress, an expired link ends on the login page (`expiredActionTokenSessionExistsMessage`), which already has **Forgot password?**.
- The page after a reset in a browser with no login in progress is Keycloak's own info page. Its texts are `accountUpdatedTitle` and `accountUpdatedMessage`, and its link back is `pixora-bff`'s `baseUrl` in the realm (`http://localhost:8081/welcome` in dev), shown as "Back to Pixora" (`backToApplication`). Change `baseUrl` with the redirect URIs at go-live.

Keycloak shows `accountUpdatedTitle` and `accountUpdatedMessage` after **any** required action that has no redirect, not only a password reset. They say "Password changed" because the reset is the only such action in Pixora today (`verifyEmail` is off, nobody sends execute-actions emails). Whoever turns on another required action must change these texts.

When the Keycloak image changes, compare `login-update-password.ftl` and `error.ftl` with the new `theme/keycloak.v2/login/login-update-password.ftl` and `theme/base/login/error.ftl`, and check that the message keys above still exist. Check also that `login-update-password.ftl` still sends `logout-sessions=on`: without it a reset leaves an attacker's session alive ([threat model](../../docs/security/login-and-sign-up.md#5-open-risks), R10). `compose/smoke.sh` checks it, but CI doesn't run the smoke test; the forgot-password end-to-end journey (PIXO-41) adds the CI guard.

## Change the theme

The dev stack mounts the folder into Keycloak, which runs in dev mode (`start-dev`) without a theme cache: edit a file and reload the page. The realm setting `loginTheme` only applies to a new realm import, so on an existing dev stack run `docker compose down -v` once ([compose/README.md](../../compose/README.md#start-stop-reset)). `compose/smoke.sh` checks the theme, the login error messages, every sign-up message and the forgot-password pages. An existing dev stack needs `docker compose down -v` once for the realm's `baseUrl`.
