# Blankit demo guide

Open https://blankit.amplify.app and sign in with the admin code, then press **Demo → Reset demo**. This clears the demo for everyone using it.

Press **Demo → Open the admin page**. **Overview → What's next** there always says who has to act now and opens that person's page. You can also use the Shelter, Volunteer and Hub tabs.

## The main story: a shelter needs fewer

1. **Shelter A** asks for 30.
2. **Admin:** press **Approve**. Drivers for Shelter A shows why Asha is first.
3. **Asha** accepts, then presses **Drive** and **Arrive**.
4. **Kamla Nagar:** press **Approve pick-up**.
5. **Shelter A** changes 30 to 5.
6. **Shelter B** sees the spare blankets and asks for 15.
7. **Asha** adds the stop, drives, and confirms 5 at Shelter A and 15 at Shelter B.
8. **Kamla Nagar** adds the last 10 back to stock.

The overview ends with 780 in stock, 0 in transit and 20 delivered: 800 in total, as at the start.

## The urgent story: a shelter needs more

1. Do steps 1 to 4 above.
2. **Shelter A** changes 30 to 40 and ticks **This is urgent**.
3. **Shelter B** gives 10.
4. **Asha** collects them and delivers 40.
5. **Shelter B** automatically has a request for 10 back. It skips approval and goes first.

## Other cases

| Case | How to show it | What you see |
|---|---|---|
| Driver declines | Asha presses Decline | The next driver is asked |
| Driver doesn't answer | Wait 3 to 4 minutes | The next driver is asked |
| Too much for one driver | Shelter A asks for 80, Asha accepts, then change it to 150 | Asha takes 100; the rest needs a new request |
| Large request | Shelter F asks for 250 | The main hub covers it, because the Northeast desk only holds 100 |
| Loads of 100 or more | Ask for 120 and accept | Loading waits until the shelter presses **We confirmed by phone** |
| Hub runs low | After a delivery, open that hub and press **Ask for blankets** | The main hub gets **Send** |
| Resting driver | Open Ravi after a reset | A timer and **End rest** |
| Wrong count at check-in | Enter 8 when 10 come back | Rejected. It shows in API and data → Conflicts |
| Two people edit one request | Open Shelter A in two windows and change both | The second is told someone got there first |

**For the phone app:** sign in as Meera. After a reset, a request from Shelter F asks Meera first, once the hub approves it.

## Say this in the video

Positions, travel times and people are simulated. The roads, the AWS backend and the DynamoDB writes are real.

Keep login codes off the screen while recording.
