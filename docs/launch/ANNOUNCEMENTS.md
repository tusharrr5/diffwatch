# Announcement drafts

**Not posted.** For use only after the release is approved. Edit them into your own voice; the numbers must stay with their caveats.

## LinkedIn

> I've spent the last months building DiffWatch, my main project as a CSE student: a tool that tells you what a TypeScript pull request could break.
>
> A one-line change to an exported function can break code three files away, and code review rarely looks that far. DiffWatch:
> - compares two commits with the TypeScript compiler API;
> - finds each changed export's contract change, every file that imports it, and the tests that reach it;
> - shows the import path behind each claim, so you can check it instead of trusting it.
>
> It never runs the analyzed code, and the same input gives the same report.
>
> What I learned most from was measuring it honestly:
> - I registered the evaluation rules before each benchmark run.
> - On six open-source repositories it had never seen, it reached 0.978 precision and 0.982 recall, but only 37.6% of its claims could be independently checked.
> - An earlier held-out round failed (0.675 precision), and that failure drove the fixes.
>
> It runs as a CLI, a GitHub Action, and a self-hosted GitHub App (tested against a simulated GitHub so far). An independent security review found 7 high and medium issues, all now fixed with regression tests.
>
> Website with recorded reports: https://diffwatch.tusharbhojwani.tech
> Code, benchmark and limitations: https://github.com/tusharrr5/diffwatch
>
> #TypeScript #StaticAnalysis #DeveloperTools #OpenSource

## Developer community (e.g. a "Show" post or a TypeScript forum)

> **DiffWatch: what does this TypeScript PR break, and who depends on it?**
>
> DiffWatch is a static change-impact tool for JS/TS repositories. Given two commits, it reports:
> - **contract changes** in exported functions, types, interfaces and classes, classified breaking, possibly breaking or non-breaking with the type checker (variance-aware: widening a parameter is fine, narrowing it breaks);
> - **consumers:** every importing file, through barrels, tsconfig paths, package self-imports and workspace packages;
> - **tests** that reach the change, nearest first.
>
> Each claim comes with its import path.
>
> Design constraints:
> - it never runs the target's code (no install, no build), and is deterministic;
> - blind spots are listed, not hidden: dynamic imports, non-JS files, CommonJS exports.
>
> Measured, with the caveats up front:
> - **Held-out round** (6 repos, 60 commits, registered first): consumer precision 0.978 and recall 0.982 on the 37.6% of claims an oracle (`findReferences`) could judge. Cross-workspace-package claims are unmeasured.
> - **File-level tools** (madge, dependency-cruiser) on the same commits: precision 0.138, recall 0.652. All their answers were scored; DiffWatch's unjudged claims were not.
> - **Contract severity:** 300/300 on injected single-function edits.
>
> CLI and GitHub Action today, plus a self-hosted GitHub App that has not seen real traffic yet. Feedback on false positives is most welcome: each PR comment has a "Not useful?" link.
>
> https://diffwatch.tusharbhojwani.tech · https://github.com/tusharrr5/diffwatch

## Sources

`docs/BENCHMARK_RESULTS.md` (heldout3, heldout2, Q2, Q3b), `docs/SECURITY_REVIEW_FINAL.md`.
