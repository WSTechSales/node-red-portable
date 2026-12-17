# Pacing only counts once tested on hardware

The simulators are not trusted for timing. Every device's command pace and poll pace start conservative and are recorded as confirmed only after a hardware test. At 2 msg/s the APO accepted commands in the simulator but stopped changing volume on the real bar, so the APO runs at 1 msg/s, and each device must satisfy `GETs × poll pace < poll interval`.
