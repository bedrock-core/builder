# 0003. Scheduling, reuse, and publication

Rust orders jobs using their declared artifact requirements and rejects cycles and conflicting output claims. It schedules independent jobs within the configured concurrency limit. Node executes each batch and applies successful results in plan order.

A reusable job records its implementation, settings, compiler target, and observed inputs. Inputs can include file contents, missing paths, directory membership, resolution candidates, and artifacts. A cache hit restores outputs, claims, and watch inputs together. Work with untracked inputs runs fresh.

Rust stages the complete output under a lock. Validation runs against staging before Builder commits it. A failed or superseded build preserves the last published snapshot. A successful build removes outputs whose producers disappeared. Watch reloads configuration and plugins for each build and commits only the current generation.
