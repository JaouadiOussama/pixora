# Common passwords

`pixora-common-passwords.txt` is the list behind the realm's `passwordBlacklist(pixora-common-passwords.txt)` rule: Keycloak refuses a new password found in it ([ASVS 5.0](https://github.com/OWASP/ASVS) 6.2.4, [authentication.md](../../../docs/authentication.md#6-sign-up)). It is third-party data, vendored as [ADR-0028](../../../docs/decisions/0028-vendored-third-party-data.md) describes, so `.gitattributes` marks it `linguist-vendored` and it isn't counted in PR size.

| What           | Value                                                                                                                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source         | [SecLists](https://github.com/danielmiessler/SecLists), `Passwords/Common-Credentials/xato-net-10-million-passwords-10000.txt` (the 10,000 most used passwords of Mark Burnett's data) |
| Commit         | `d768eca266c5332ba677e03db1a7f4b41e4e1eb4`                                                                                                                                             |
| Licence        | MIT, copyright Daniel Miessler (the `LICENSE` file next to this one is SecLists' own). MIT allows redistribution in an Apache 2.0 project                                              |
| Entries        | 3309, one per line, lower case, 8 characters or more                                                                                                                                   |
| SHA-256 (list) | `36ad89da1f34045dfb8383aab1844bbf8f323ce40fd42b420baa4c313a2db860`                                                                                                                     |

Keycloak compares the lower-cased password with the list, so the list is lower case. Shorter entries are dropped because the realm already refuses passwords under 8 characters.

## How the file is derived

From the repository root:

```bash
curl -sf https://raw.githubusercontent.com/danielmiessler/SecLists/d768eca266c5332ba677e03db1a7f4b41e4e1eb4/Passwords/Common-Credentials/xato-net-10-million-passwords-10000.txt \
  | tr -d '\r' | awk 'length($0)>=8' | tr 'A-Z' 'a-z' | awk '!seen[$0]++' \
  | sha256sum
```

The result must be the SHA-256 above, and `sha256sum keycloak/vendor/password-blacklists/pixora-common-passwords.txt` must give it too. To update the list: change the commit and the command here, regenerate the file and the SHA-256, and open a normal PR.
