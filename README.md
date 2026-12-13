# Example 15

Library of Undiscovered Inventions · third edition

A searchable index of reported observations in scientific publications and patents. Each entry lists the conditions, the measured or calculated results and a reference to the original source.

| Collection | Entries |
| --- | ---: |
| Observations | 1,350 |
| Abstract excerpts | 48,785 |
| Source index | 8,238,045 |

## Using the reader

Open the published site or serve this directory with a static HTTP server. No build step or account is required. The browser loads the abstract collection and parts of the source index on demand.

Search for E15-715 to see the effect of freezing sheep’s milk on cheese flow. E15-02 contains the paint comparison that gives this collection its name.

## Files

- [Observations as CSV](Example-15.csv) and [JSON](Example-15.json) include source links.
- [Search audit](Search-audit.zip) includes search terms, coverage, queries and screening counts.
- [Reader](reader.js) and [styles](reader.css) contain the browser interface.
- [Index page](index.html) contains the record data, catalog metadata and search worker. Files in Sources are Brotli-compressed binary index segments. The browser checks each segment against its SHA-256 digest.

## Scope and credits

This collection does not establish replication, novelty or patent status. See Search method in the reader for collection-specific limitations and acknowledgments.

The original publications and excerpts are subject to their respective rights. OpenAlex and the Hilbium conversion use CC0. Adapted material from *300 Years of British Patents* by Berkes, Chen and Tranchero uses [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Adapted patent metadata from [baber/WOPTO](https://huggingface.co/datasets/baber/WOPTO) uses [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Courtesy of the U.S. National Library of Medicine. NLM does not endorse this library.

The embedded [Brotli decoder](https://github.com/google/brotli/blob/v1.2.0/js/decode.js) is adapted from version 1.2.0 under the [MIT license](LICENSE-brotli.txt).

