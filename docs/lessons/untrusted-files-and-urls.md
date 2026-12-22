# Untrusted files, image bytes and URLs on the server

**Read this when you change:** `src/endpoints/characters.js`, `src/endpoints/sprites.js`, `src/external-media-import.js`, `src/provider-image-download.js`, `src/provider-url-validation.js`, `src/image-file-type.js`, `src/png/extract.js`, `src/character-card-parser.js`, `src/charx.js`, `src/byaf.js`, `src/jimp-safe.js`, `src/transformers-image.js`, `src/endpoints/stable-diffusion.js`.

## A file type comes from the bytes

- **Rule:** Store an uploaded or archived image only when `isImageFile(extension, buffer)` from `src/image-file-type.js` accepts it: an image extension and image leading bytes of that type. Keep the archive's bytes unchanged. A single sprite upload with a wrong extension takes the one from `getImageExtension()`.
- **Why:** A file named like an image stores other data under a type that the server then serves.
- **Guard:** `tests/unit/data/character-archive-assets.test.js`, `tests/unit/data/sprite-upload-images.test.js`

## A length read from a file is checked against the file

- **Rule:** A parser that allocates or copies by a length that the file declares first checks that the file holds that many bytes. `src/png/extract.js` walks the chunk headers up to IEND (`checkChunkBounds()`) and throws when a chunk runs past the end. `png-chunks-extract` alone does not.
- **Why:** A card with a huge declared chunk length makes the parser allocate and checksum before it finds the file is short.
- **Guard:** `tests/unit/data/png-chunk-bounds.test.js`, `tests/unit/data/png-chunk-fuzz.test.js`

## A resize of untrusted image bytes has a size cap

- **Rule:** Resize untrusted images with `safeCover()` from `src/jimp-safe.js`. It throws `RangeError` for a target above `MAX_SAFE_COVER_DIMENSION` (8192) or `MAX_SAFE_COVER_PIXELS` only when that target enlarges the source. Read image headers asynchronously (`fs.promises.open()`), never with `fs.openSync()`.
- **Why:** A hostile crop request forces multi-gigabyte allocations (comment at `src/jimp-safe.js`), and a synchronous header read blocks the event loop.
- **Guard:** `tests/unit/data/image-and-thumbnail-pipeline.test.js`, `tests/unit/android/android-avatar-resource-budget.test.js`

## Untrusted bytes reach the image decoder

- **Rule:** Pass bytes from a request to jimp only after `decodeRawImage()` has checked the signature, or keep `@jimp/core` at the lock entry `1.6.1` or later (it takes `file-type` `^21.3.3`). Do not downgrade that lock entry.
- **Why:** A header that the decoder cannot handle can block the event loop, and one request freezes the server.
- **Guard:** partial: `tests/unit/connections/transformers-image.test.js` (a malformed ASF header gives `null` in under 1 s; `decodeRawImage()` only). `tests/unit/ci/dependency-floors.test.js` (both lock files hold `@jimp/core` 1.6.1 or later with `file-type` 21.3.3 or later).

## A URL named by imported content is fetched through the shared helpers

- **Rule:** Fetch a URL that imported content names only when the request field `import_external_media` is a true form and `allowExternalMediaImport` is not `false` (`shouldImportExternalMedia()`). Check each URL and each redirect hop with `isValidExternalMediaUrl()`, refuse `https:` to `http:`, and fetch through `getUntrustedRequestAgent()`. Keep a failed URL unchanged, and store a file with `storeWithoutReplacing()`.
- **Why:** A card or lorebook makes the server request private addresses or replace a user's file.
- **Guard:** `tests/unit/data/external-media-import.test.js` (who can turn it on; redirects; never replaces; agent)

## URLs that a provider's answer returns

- **Rule:** Download an image from a URL that a provider returns only with `downloadProviderImage()` (HTTPS without credentials, at most 3 redirects checked by hand, 25 MiB, 30 seconds, no API key, through `getUntrustedRequestAgent()`). Send the client only the message of `ProviderImageDownloadError`. Custom keeps plain HTTP links to another host: `fetchUntrustedUrl()` and `readResponseBufferBounded()`, same limits.
- **Why:** A bare `fetch(url)` follows redirects anywhere and reads any size. On Bun `node-fetch` ignores `agent`.
- **Guard:** `tests/unit/connections/provider-image-download.test.js` (agent, manual redirects, no credentials; three redirects; size; time; loopback refused), `tests/unit/connections/nanogpt-image-generation.test.js` (no API key), `tests/unit/connections/provider-image-url-downloads.test.js` (TogetherAI, BFL, fal.ai, AI/ML API, Z.AI, Custom).

## A job URL from a provider's answer receives the key only on the provider's host

- **Rule:** Before a request that carries the API key, check a status, polling or response URL that a provider's answer names with `isProviderJobUrl(url, domain)`. On another host, make no request.
- **Why:** An answer from a hostile or hijacked service names any address, and the request would send the key there.
- **Guard:** `tests/unit/connections/provider-image-url-downloads.test.js` (fal.ai and BFL)

## Provider URL segments and Bun-safe untrusted fetches

- **Rule:** Validate caller regions, subdomains, and path segments with `src/provider-url-validation.js` before interpolating into provider URLs. Fetch untrusted URLs through `fetchUntrustedUrl()`, which refuses private addresses. Only a host from `whitelistImportDomains`, checked on every hop, passes `allowPrivateAddresses: true`.
- **Why:** Raw URL interpolation redirects stored API keys or traverses provider paths, and Bun ignores `options.agent` on `node-fetch`.
- **Guard:** `tests/unit/server/security-ssrf-and-provider-urls.test.js`, `tests/unit/server/search-visit.test.js`, `tests/unit/server/whitelisted-private-host-downloads.test.js`
