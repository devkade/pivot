---
name: principle-redesign-from-first-principles
description: "Apply when integrating a new requirement into an existing design."
disable-model-invocation: true
---

# Redesign From First Principles

When integrating a change, don't bolt it onto the existing design. Redesign as if the requirement had been a foundational assumption from the start.

- Read all affected files and understand the current design
- Ask: "if we were writing this from scratch with this new requirement, what would we build?"
- Propagate the change through every reference: types, docs, examples, rationale sections
- Think about the whole redesign, then deliver it incrementally

This is the method for preserving option value when integrating changes into an existing design.

**Names and registries count as design.** Renaming a thing in a flat namespace moves the collision, it does not remove it. When the old name stays claimed by a registry, a lockfile, a package index, or another owner's install, the new name is a second claim on the same problem: whoever updates the old entry re-creates the old name, and the renamed copy drifts out of every update path. Redesign the name in that namespace before adopting it, and migrate the registry entry in the same change, not after.
