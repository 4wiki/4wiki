# Upload

**More features bundled here... → Upload** (upload server only, while `/upload`
is enabled)

| Field | What to put in it |
| --- | --- |
| **Pending upload expiry (minutes)** | Positive number, at most 35791. |
| **Max file size (MB)** | Positive number, at most 2048, and no larger than the total limit. |
| **Max total size (MB)** | Positive number, at most 2048. |
| **MediaWiki session reuse (minutes)** | Positive number. How long a login session is kept. |

The defaults are 15 minutes, 100 MB, 200 MB and 10 minutes. All four values are
required and are stored as milliseconds or bytes.

[Back to Server panel overview](README.md)
