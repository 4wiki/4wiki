---
hidden: true
---

# Upload

Controls the limits for `/upload`: how long an upload waits for approval, how large one file and the whole upload may be, and how long a MediaWiki login is reused. It only affects the upload server.

To find it in the admin panel, open **More features bundled here... → Upload** (upload server only, while `/upload` is enabled).

## Fields

| Field                                 | What to put in it                                                  |
| ------------------------------------- | ------------------------------------------------------------------ |
| **Pending upload expiry (minutes)**   | Positive number, at most 35791.                                    |
| **Max file size (MB)**                | Positive number, at most 2048, and no larger than the total limit. |
| **Max total size (MB)**               | Positive number, at most 2048.                                     |
| **MediaWiki session reuse (minutes)** | Positive number. How long a login session is kept.                 |

## Example

The defaults are:

| Setting                 | Value      |
| ----------------------- | ---------- |
| Pending upload expiry   | 15 minutes |
| Max file size           | 100 MB     |
| Max total size          | 200 MB     |
| MediaWiki session reuse | 10 minutes |

All four values are required and are stored as milliseconds or bytes.
