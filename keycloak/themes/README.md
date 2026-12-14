# Keycloak themes

`pixora/login/` is the login theme of the `pixora` realm (`loginTheme` in [pixora-realm.json](../pixora-realm.json)). It extends Keycloak's default login theme (`keycloak.v2`) and overrides only the registration page, so the login form behaves exactly like Keycloak's: a wrong password and an unknown user both show "Invalid username or password.", the username is kept and the password field is emptied ([authentication.md](../../docs/authentication.md#3-login)).

| File                                    | What it does                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------- |
| `login/theme.properties`                | Parent theme and stylesheets                                                    |
| `login/register.ftl`                    | The sign-up page (a copy of Keycloak's, see below)                              |
| `login/messages/messages_en.properties` | The page title, the "Log in" and "Sign up" texts and the sign-up rule messages  |
| `login/resources/css/pixora.css`        | The palette (CSS custom properties) and the look of the card, buttons and links |
| `login/resources/img/logo.svg`          | The wordmark                                                                    |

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

## Change the theme

The dev stack mounts the folder into Keycloak, which runs in dev mode (`start-dev`) without a theme cache: edit a file and reload the page. The realm setting `loginTheme` only applies to a new realm import, so on an existing dev stack run `docker compose down -v` once ([compose/README.md](../../compose/README.md#start-stop-reset)). `compose/smoke.sh` checks the theme, the login error messages and every sign-up message.
