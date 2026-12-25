# Releasing

Pushing a version tag does everything: tests, GitHub release, new version on addons.mozilla.org (AMO), and the store page's text, icon and screenshots from `store/`.

## Once: give GitHub the AMO keys

1. Sign in at https://addons.mozilla.org/developers/addon/api/key/ and generate credentials.
2. Add them as repository secrets. Each command asks for the value:

```bash
gh secret set AMO_JWT_ISSUER --repo Beelzebub536/chatscan
```
```bash
gh secret set AMO_JWT_SECRET --repo Beelzebub536/chatscan
```

Without the secrets, the workflow makes the GitHub release and skips AMO.

## Every release

1. Set the same `version` in `manifest.json` and `package.json`, commit, push.
2. Tag it. The message becomes the release notes on GitHub and AMO:

```bash
git tag -a v0.2.1 -m "Fix Gemini export" && git push origin v0.2.1
```

Mozilla emails when the version is live, usually within a day. If a run fails halfway, fix the cause and use *Re-run jobs*; AMO refuses a version number it already has.

## The store page

`store/listing.json` holds the name, summary, description, tags and notes for reviewers. `store/*.png` are the pictures; their captions are in `store/images.mjs`.
