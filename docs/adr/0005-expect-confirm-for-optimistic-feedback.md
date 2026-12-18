# Optimistic panel feedback goes through Expect → confirm (or self-contained UI components)

To show a press immediately without breaking [0004](0004-state-only-from-replies.md), static panel pages use one instance of the **Expect → confirm** component per page. Self-contained dynamic UI components (`nhd-matrix-ui`, `nhd-videowall-ui`) whose paged button slots do not map 1:1 to static keys may own their own timed pending expectations inside their own node context (never in flow context), confirming from real device state and reverting to device truth on timeout.

## Considered Options

- Inline "held feedback" triggers built next to each command that needed them, with the hold in flow context (`flow.homeFeedbackHeld`, from the E4 v14 flow): replaced in the v4 refactor by reusable components, so the logic is written once instead of per command. Flow context now never holds device state or pending panel feedback.
- Routing dynamic paged UI slots through an external `Expect → confirm` instance: rejected, because a single panel slot changes which endpoint or logical screen it represents as the user pages, so pending state belongs beside the slot-to-endpoint mapping inside the UI component.
