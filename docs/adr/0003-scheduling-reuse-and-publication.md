# 0003. Scheduling, reuse, and publication

Rust orders jobs using their declared artifact requirements and rejects cycles and conflicting output claims. It schedules independent jobs within the configured concurrency limit. Node executes each batch and applies successful results in plan order.

A reusable job records its implementation, settings, compiler target, and observed inputs. Inputs can include file contents, missing paths, directory membership, resolution candidates, and artifacts. A cache hit restores outputs, claims, and watch inputs together. Work with untracked inputs runs fresh.

Rust stages all outputs and locks each destination. Pack validation sees the full snapshot before deployment. Each replacement is staged on the destination's filesystem, and a failed replacement rolls back destinations already committed by the build. A successful build removes obsolete files from each replaced directory. Watch reloads configuration and plugins for each build and commits only the current generation.
