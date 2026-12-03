# Korean queries and an optional KCI source

Refs #228. Investigation note, 2026-12-02; owner decision and implementation 2026-12-03 (see Decision below).

## OpenAlex Korean queries

### Method

Unauthenticated `GET https://api.openalex.org/works?search=...&per-page=1` (the same `search` parameter `src/lit/sources.ts` sends), reading `meta.count` and the top three titles only. No key, no stored response bodies.

### Results (2026-12-02)

| Query | Count |
| --- | --- |
| 개발협력 데이터 관리 | 83 |
| 공공기관 데이터 거버넌스 | 224 |
| 데이터 거버넌스 | 967 |
| 데이터 관리 (two words) | 13,579 |
| 데이터관리 (one compound word) | 135 |
| 개발협력 기관 데이터 관리 체계 | 46 |
| 개발협력기관의 데이터 관리 (compound + particle 의) | 2 |
| 공공기관의 데이터 거버넌스 체계 구축 | 87 |
| development cooperation data management | 2,030,506 |
| public agency data governance | 1,096,542 |
| filter `language:ko` (no search) | 3,148,948 |

Top results for every Korean query were Korean-language works on topic.

### Finding

Mostly tokenization, partly coverage.

- OpenAlex splits Korean text on whitespace only. It applies no morphological analysis: a compound (데이터관리) or a word with an attached particle (기관의) is one token and matches only that exact surface form. 데이터 관리 and 데이터관리 differ by a factor of 100, and adding the particle 의 drops a query to 2 hits. The OpenAlex search docs document stemming and stop words for English only; the counts above are consistent with no Korean analyzer.
- Search terms combine with AND, so each extra Korean token multiplies the loss. Natural-sentence Korean queries, such as those in the pilot, reach zero quickly.
- Coverage is real but narrower than the citation databases: about 3.1M works are tagged `ko`, and they come mainly through DOI registration (Crossref) and repositories. Journals without DOIs are largely absent, which matches the pilot observation.

### Guidance (docs only, no code)

Write Korean queries as short space-separated nouns, split compounds (데이터 관리, not 데이터관리), drop particles (기관, not 기관의), and add an English-equivalent query for each Korean one. A query-side Korean tokenizer in ares is not recommended: it would need a dictionary dependency and would still not fix coverage.

## KCI Open API as an optional `--source`

| Aspect | Finding |
| --- | --- |
| Access | A personal API key is required, issued after an application on kci.go.kr. The same data is also on data.go.kr ("한국연구재단_KCI논문정보"), with a separate ServiceKey, free, auto-approved, per-key traffic limits set by the provider (the related KCI reference service lists 5,000 calls for a development account). |
| Format | REST, XML responses. |
| Fields | Title (Korean and English), authors, abstract, publication year, journal, DOI where deposited, UCI, KCI article id. Enough for our identifier + title + year verification when a DOI exists. For non-DOI articles the identifier would be the KCI article id, which only KCI itself can resolve. |
| Terms | Data on the KCI portal is offered under KOGL (공공누리) type 1 (attribution). The bulk-data application form, however, restricts use to the applicant's lab, forbids redistribution and commercial distribution of KCI data, and requires a KCI attribution line in publications. Whether the API key terms inherit those restrictions is not stated plainly. |
| Automated use and caching | Allowed within the key's traffic quota. Storing title/author/year/DOI in a study is normal bibliographic use; storing abstracts in shared artifacts may conflict with the no-redistribution clause. |

### Verification fit

The project rule is that "verified" means identifier existence plus title and year match. A KCI record with a DOI can be verified through Crossref as today. A KCI-only record (no DOI) would need KCI itself as the resolver, which is a new verification path keyed to a credential the user must hold. That path must stay off by default and must never mark a record verified from the search response alone.

## Decision (2026-12-03)

The owner accepted the terms risk and chose DOI-only verification. `--source kci` is implemented as an opt-in source on the KCI Open API articleSearch endpoint (`https://open.kci.go.kr/po/openapi/openApiSearch.kci?apiCode=articleSearch`), keyed by `KCI_API_KEY`. Abstracts are not stored; the KCI article id is kept only in the landing URL and never verifies a record.

## Original recommendation: defer

Defer adding `--source kci` until the owner decides two points:

1. Terms: confirm with NRF (or in writing on the key page) that per-user API keys allow storing bibliographic metadata in local study files and exporting BibTeX for citing.
2. Verification scope: accept or reject KCI article id as an identifier for verification of non-DOI records.

If both are accepted, the source is small: a key read from the environment like the existing OpenAlex and S2 keys, XML parsing of title/authors/year/DOI/article id, errors naming host and status only, and fixtures that are synthetic. Until then, the docs guidance above recovers most of the pilot's zero-result Korean queries without a new source.
