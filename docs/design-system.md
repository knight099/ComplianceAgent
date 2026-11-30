# ComplyOS dashboard design system

Overview, Operations, Reports and both demo workflows share a full-width charcoal workspace. The header carries the product identity and operator shortcuts. Below it, a persistent navigation rail sits beside the overview’s responsive metric grid, access-check distributions and sources needing review.

[Workspace components](../app/ui/workspace.jsx) · [Shared shell](../app/ui/shell.jsx) · [Design tokens](../app/style.css) · [Responsive layout](../app/ui/workspace.module.css) · [Overview implementation](../app/page.jsx)

| Primitive | Usage |
| --- | --- |
| Shell | Places every page beneath the shared header, beside the navigation rail. The content area uses the available viewport width. |
| Metric | Pairs a label with a prominent value. Supply a semantic tone for status metrics. |
| Panel | Groups related content beneath a level-two heading. |
| ResultBar | Exposes a labeled percentage visually and through a native progress element. |

Use passing green for positive results, critical red for failures, warning orange for exceptions and pending work, and slate for unknowns. Pair color with a visible label. Use fluid 24–36 px page titles, 20 px for panel titles, 32 px for metric values and 14 px for navigation and distribution labels. The navigation collapses to labeled icons at widths up to 700 px. Overview metrics form four columns at 1050 px and above and two columns on narrower screens.

The overview uses the signed-in organization’s collection-health summaries. Percentages use the number of fresh employee/table checks as their denominator. With no fresh checks, the result cards use a dash and the distribution shows an empty state. The operator workspace at `/operations` loads collected assessments and exposes review, monitoring and model configuration.
