# Optimistic panel feedback goes through Expect → confirm

To show a press immediately without breaking [0004](0004-state-only-from-replies.md), each panel page has one instance of the **Expect → confirm** component. It holds pending expectations inside the component (never in flow context), confirms them from real state, and on timeout re-polls and shows what the device reports.

## Considered Options

- Flow-context "held feedback" triggers (`flow.homeFeedbackHeld`, from the E4 v14 flow): replaced in the v4 refactor. Flow context now never holds device state or pending panel feedback.
