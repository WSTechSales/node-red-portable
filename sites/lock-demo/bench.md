# Run the lock-demo bench session

Use this session to prove all 9 pages on the **Bench controller** ([ADR 0027](../../docs/adr/0027-bench-proven-tag-and-freeze.md)). An agent does the setup and checks the log. You press the panel.

## Set up (agent)

1. Check out one clean commit and write down its hash.
2. Build and push the panel, then deploy the flow:

   ```bash
   runtime/nr panel build lock-demo
   runtime/nr panel push lock-demo
   runtime/nr synctl deploy lock-demo
   ```

3. Start the recording with a new file name:

   ```bash
   runtime/nr synctl watch lock-demo --out /tmp/lock-demo-bench-1.log
   ```

4. Confirm that the NHD has a zone with two or more displays, and a wall with two or more uncovered displays.

Stop the recording with Ctrl-C at the end. It then restores the previous flows.

## Press the panel

Say the step number before each step, so the agent can match it to the log. The log records what the NHD answers, not what the flow sends. "No command" means that the log shows no answer to a route, clear, scene, CEC or reboot command, and the displays do not change.

### P1 Home and P2 Control keypad

1. Look at the status banner. It shows `NHD Online` and a running uptime.
2. Press **Displays On**, press it again, then press **Displays Off**. Each press sends one CEC command that names every decoder. The button shows `Waiting...`, then `All acked` or the outputs that did not answer.
3. Press **Control**. Enter a wrong PIN, then the right one. The wrong PIN stays on P2. The right PIN opens P3.

### P3 Zones

4. Tap a zone before you pick an input. No command.
5. Pick an input and tap two zones. Each tap sends one `matrix set`, and the input stays lit. Check the names, the lit zones and the `on n of m` counts.
6. Hold a zone for 800 ms. P9 opens with no input selected, and no command is sent.

### P9 Zone displays

7. Pick an input and tap a display. One route is sent.
8. Press **Display On**, then **Zone Off**. The first sends CEC to that display. The second sends CEC to the whole zone.
9. Hold a display for 800 ms, then hold **Whole zone** for 800 ms. Each sends one `matrix set null`, and letting go sends nothing.
10. Pick an input, start to hold a display, and press **Back** before 800 ms. P3 opens and nothing is cleared. Tap a zone. No command.
11. On P3, pick an input, then leave by **Video Wall**. Come back and tap a zone. No command. Repeat with a **Back** tap and a 600 ms **Back** hold.

### P4 Video Walls and P5 Scenes

12. Look at the wall cards. After a deploy, a card shows `No active scene` until a scene is recalled (ADR 0013). Tap a wall. P6 opens.
13. Press **Scenes**, then tap a scene. P6 opens with no input selected, and no scene is recalled.
14. Go back to P5 and hold an inactive scene for 800 ms. One `scene active` is sent, and P5 stays open. Go to P4. The card for that wall shows the scene. Use this wall for P6.

### P6 Wall Routing

15. Tap a display before you pick an input. No command.
16. Pick an input, then tap a logical screen and two uncovered displays. Each tap sends one route, and the lit tiles match what the displays show.
17. Hold an uncovered display for 800 ms. One clear is sent, and letting go sends nothing.
18. Hold a logical screen. No command.
19. Pick an input, start to hold a display, and leave the page before 800 ms. Repeat for **Scenes**, **Zones**, **Video Wall**, a **Back** tap and a 600 ms **Back** hold. No clear is sent, and P6 has no input selected when you return.
20. Start to hold a display while the agent changes the active scene from outside the panel. Let go. No route or clear reaches the old decoder.

### P8 Service keypad and P7 Service

Reboots interrupt the picture. Do this part last.

21. On P1, press the banner for less than 2 s. Nothing opens. Hold it for 2 s. P8 opens.
22. Enter a wrong PIN once. P8 stays open. Enter two more. P1 opens. Open P8 again and wait for the lockout to end. Press **Back**. P1 opens.
23. Open P8 again. Tap and hold **Delete**, then enter the right PIN. P7 opens.
24. Look through all five categories. Tap a target, then hold one for just under 3 s. No command.
25. Hold one encoder for 3 s, then one decoder, then one zone. Each shows `Rebooting m:ss` until it is back online. The agent checks the reply format, and that the state does not clear early.
26. Hold **Controller** for 3 s. It shows `Rebooting m:ss` while the NHD is offline, then clears with a new uptime.
27. While the NHD is offline in step 26, press **Home** and hold the banner for 2 s. P8 still opens.
28. On P7, tap **Back**. P1 opens. Return to P7 and hold **Back** for 600 ms. P8 opens locked.

## Finish (agent)

1. Check every step against the log. Look for unparsed replies and commands sent too close together.
2. Write the date, the commit, and a pass or fail for each page in `notes.md`.
3. If all 9 pages passed, tag the deployed commit and push the tag:

   ```bash
   git tag -a bench-YYYY-MM-DD <commit> -m "lock-demo: all 9 pages passed on the bench"
   git push origin bench-YYYY-MM-DD
   ```

4. If a page failed, file a bug for it and do not tag. After the fix, deploy the new commit and run the whole session again, because the tag covers all 9 pages on one commit.
