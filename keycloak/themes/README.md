# Keycloak themes

`pixora/login/` is the login theme of the `pixora` realm (`loginTheme` in [pixora-realm.json](../pixora-realm.json)). It extends Keycloak's default login theme (`keycloak.v2`) and overrides no template, so the login form behaves exactly like Keycloak's: a wrong password and an unknown user both show "Invalid username or password.", the username is kept and the password field is emptied ([authentication.md](../../docs/authentication.md#3-login)).

| File                                    | What it does                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------- |
| `login/theme.properties`                | Parent theme and stylesheets                                                    |
| `login/messages/messages_en.properties` | The page title and the "Log in" texts; English only                             |
| `login/resources/css/pixora.css`        | The palette (CSS custom properties) and the look of the card, buttons and links |
| `login/resources/img/logo.svg`          | The wordmark                                                                    |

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

## Change the theme

The dev stack mounts the folder into Keycloak, which runs in dev mode (`start-dev`) without a theme cache: edit a file and reload the page. The realm setting `loginTheme` only applies to a new realm import, so on an existing dev stack run `docker compose down -v` once ([compose/README.md](../../compose/README.md#start-stop-reset)). `compose/smoke.sh` checks the theme and the login error messages.
