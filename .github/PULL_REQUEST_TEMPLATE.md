## Summary
<!-- Briefly describe what this PR changes and why. Link any related issue with "Fixes #123". -->

## Changes
-

## How to Test
<!-- Commands you ran to verify this change (unit tests, shim build, GPU smoke test if applicable). -->
```sh
sh shim/build.sh shim/build
PYTHONPATH=src python3 -m unittest discover -s tests -v
```

## Checklist
- [ ] My changes stay focused and follow the existing code style.
- [ ] I added or updated tests for any behavior changes.
- [ ] `sh shim/build.sh shim/build` and unit tests pass locally.
- [ ] No secrets, tokens, or private credentials are included.
