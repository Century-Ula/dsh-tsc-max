# dsh-TSC-MAX · Prompt Enhancement and One-click Optimization — English Introduction

## 1. What it is
This is a DeepSeek Harness prompt-enhancement plugin. When trigger conditions and scope match, it appends configured prompts to the submitted user message and provides a one-click whale button that rewrites the composer draft.

## 2. Key features
1. Appends configured supplementary prompts to submitted messages according to rules.
2. Uses trigger conditions and scope to limit when rules apply.
3. The one-click whale in the composer rewrites the draft under configured settings.
4. Rules and options are managed from the settings page.

## 3. Requirements and dependencies
Requires DeepSeek Harness and Node.js ≥ 20. Runtime is self-contained in lib/, with cordis.patch.yml, locale, icon.svg, README.md and docs/. There are no third-party npm runtime dependencies.

## 4. Installation
Extract dsh-tsc-max-3.6.1.zip and load/enable it through DSH local plugin installation. Configure rules and options on the plugin settings page after enabling. Replace the old directory when upgrading.

## 5. Usage
Define supplementary prompts, triggers and scope in settings, then submit messages normally for matching rules to apply. While drafting, click the whale in the composer for a one-click optimization.

## 6. Package and verification
The current release version is **3.6.1**. Release files include `dsh-tsc-max-3.6.1.zip`, a SHA-256 checksum sidecar and build metadata. They are available in the repository’s `releases/` directory and as assets of this version’s GitHub Release. Verify checksums after download.

## 7. Compatibility and limitations
Version 3.6.1 updates release metadata and verification only and does not change prompt injection or whale behavior. The plugin rewrites messages or drafts according to user configuration; review results before sending.
