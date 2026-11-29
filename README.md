<a href="https://geometor.github.io/seer/"><img src="docsrc/_static/logo.png" alt="GEOMETOR • seer Medallion" align="right" width="150"></a>

# GEOMETOR • seer

**Visit the Online Archive:** https://geometor.github.io/seer/

<p align="center">
  <a href="https://geometor.github.io/seer/"><img src="docsrc/_static/social/banner.png" alt="GEOMETOR • seer featured graphic"></a>
</p>

**SEER • Multi-agent Python program-synthesis engine for abstract visual reasoning (ARC-AGI)**

## Mission

`geometor/seer` is part of the interconnected [GEOMETOR](https://geometor.com) semantic digital archive. It provides a multi-agent program-synthesis framework designed to tackle abstract visual reasoning benchmarks (such as ARC-AGI) through collaborative cognitive topologies. By combining natural language concept formation ("Dreamer"), Python code synthesis ("Coder"), and rigorous execution sandboxes, it liberates visual pattern discovery into inspectable symbolic transformations across the GEOMETOR corpus.

## Capabilities & Interactive Docs

- [SEER Reasoning Engine](https://geometor.github.io/seer/) — Multi-agent program synthesis and visual reasoning documentation.
- [Blind Puzzle Arena](https://geometor.github.io/seer/modules/) — Clean-room trial dealing, strict two-attempt submission protocols, and stdio MCP server integration.
- [Session & Trial Architecture](https://geometor.github.io/seer/usage/) — Comprehensive JSON session logging, cell-accuracy metrics, and visual difference maps.
- [Agent Topologies & Workflows](https://geometor.github.io/seer/mission/) — Collaborative problem-solving configurations including Single-Seer and Dreamer-Coder pipelines.

## Architecture

SEER structures reasoning around collaborative AI roles and execution sandboxes:

1. **Dreamer**: Analyzes ARC grid examples, identifies invariant geometric transformations, and writes natural language programs.
2. **Coder**: Synthesizes verified Python transformation functions from the Dreamer's specifications.
3. **Arena & MCP**: Delivers clean-room blind puzzle trials with zero test output leakage and evaluates candidate solutions via stdio JSON-RPC.
4. **Session Loggers**: Preserves complete empirical traces—prompts, responses, synthesized code, test executions, and visual diffs.

## Repository Contents

- `docsrc/` — RST documentation, guides, and API tracks compiled by [PHOTON publish](https://github.com/photon-platform/publish).
- `src/geometor/seer/` — Multi-agent synthesis engine, arena protocol, stdio MCP server, and session managers.

## Local Build & Verification

```bash
publish build
uv run --no-sync pytest
```
## Part of the GEOMETOR Knowledge Archive

Explore all **74 Book Codices** and **11 Mathematical Catalogs** at https://geometor.com/books/.
