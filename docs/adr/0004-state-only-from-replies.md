# State comes only from device replies

Device state is written only when the device replies, into one `global.<prefix>` object per device, storing values rather than flags. If a command fails, the state stays truthful, and mutually exclusive states (input A vs input B) cannot contradict each other. The cost is that the panel cannot show a press until the device answers; [0005](0005-expect-confirm-for-optimistic-feedback.md) covers that gap without writing state.
