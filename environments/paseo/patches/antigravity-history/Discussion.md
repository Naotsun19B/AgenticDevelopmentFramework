# Windows session history verification

Reported in [issue #11136](https://github.com/getpaseo/paseo/issues/11136#issuecomment-7723142574). These are local verification notes.

On Windows with Paseo v0.21.3 and agy 1.5.30, the session list contained 42 paths in the form `/D:/My%20Repo`. The stock workspace filter found no matches for a workspace with a space in its name. Converting the drive path and decoding it once yielded two matches for that workspace.

To reproduce, compare Import session for the same workspace and account before and after normalization. Check that ordinary paths remain unchanged and malformed escapes do not prevent listing other sessions.
