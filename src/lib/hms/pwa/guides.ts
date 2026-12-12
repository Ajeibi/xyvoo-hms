/**
 * Plain-language help for the department apps. Read by the in-app guide page. Keep steps short: they are
 * read on a phone, by someone standing at a front desk or in a corridor.
 */

export type GuideStep = string;
export type PlatformGuide = {
  id: "android" | "iphone" | "windows" | "mac";
  title: string;
  /** One line on what the person needs first. */
  before: string;
  steps: GuideStep[];
  notes: string[];
};

export const STAFF_GUIDES: PlatformGuide[] = [
  {
    id: "android",
    title: "Android phone or tablet",
    before: "Use Chrome. Open the install link your manager sent you, from a message or by scanning the QR code with the camera.",
    steps: [
      "Tap the link. The page shows your department's app and icon.",
      "Tap Install. If you do not see the button, tap the three dots at the top right of Chrome, then Install app (or Add to Home screen).",
      "Tap Install again to confirm. The app appears with your other apps.",
      "Open the app from your home screen. Sign in with your own username and password.",
      "When asked, tap Turn on alerts so new tasks and tickets reach you.",
    ],
    notes: [
      "Your manager's link works for a few days and then stops. Install before it expires, or ask for a new one.",
      "Every department keeps working when the signal drops, on the same screens. Look for the strip at the top: Online, Offline or Syncing.",
      "Anything you save without signal is marked Not synced yet and is sent by itself when the signal returns. If the hotel's records changed meanwhile, it waits in Needs attention for a lead to decide.",
      "Refunds always need a connection.",
    ],
  },
  {
    id: "iphone",
    title: "iPhone or iPad",
    before: "Use Safari (not Chrome or another browser). You need iOS or iPadOS 16.4 or newer for alerts.",
    steps: [
      "Open the install link your manager sent you in Safari.",
      "Tap the Share button (the square with an arrow pointing up) at the bottom of the screen.",
      "Scroll down and tap Add to Home Screen, then tap Add.",
      "Close Safari and open the app from your Home Screen. It starts at the sign-in screen: sign in with your own username and password.",
      "Tap Turn on alerts when the app asks. This works only in the app on your Home Screen, not in Safari.",
    ],
    notes: [
      "An iPhone cannot be set up remotely, and there is no Install button. These steps are how it is done.",
      "The app on your Home Screen keeps its own sign-in, separate from Safari.",
      "iPhone does not send saved actions in the background. Open the app once you have signal and it sends them.",
    ],
  },
  {
    id: "windows",
    title: "Windows computer",
    before: "Use Chrome or Edge. Open the install link your manager sent you.",
    steps: [
      "Click Install on the page. If you do not see it, click the install icon at the right end of the address bar, or the three dots, then Apps, then Install this site as an app.",
      "Click Install to confirm. The app opens in its own window and is added to the Start menu.",
      "Sign in with your own username and password.",
      "Optional: pin it to the taskbar (right-click its icon, then Pin to taskbar).",
    ],
    notes: [
      "You can install more than one department app on the same computer. They appear as separate apps with different icons.",
      "If you share the computer, sign out when you finish.",
    ],
  },
  {
    id: "mac",
    title: "Mac",
    before: "Use Safari 17 or newer, or Chrome. Open the install link your manager sent you.",
    steps: [
      "Safari: choose File, then Add to Dock. Name it if asked, then click Add.",
      "Chrome: click the install icon at the right end of the address bar, then Install.",
      "Open the app from the Dock or the Launchpad and sign in with your own username and password.",
    ],
    notes: ["If you share the Mac, sign out of the app when you finish."],
  },
];

export const ADMIN_GUIDE: { title: string; steps: string[]; rules: string[] } = {
  title: "For admins and owners",
  steps: [
    "Open Settings, then Department apps.",
    "Staff phones: pick the department, choose how many days the link works, and press Send install link. A QR code and a link appear once. Send it to the staff member, or let them scan the QR code on your screen.",
    "The staff member installs on their own device and signs in as themselves. You never sign in on their device.",
    "Front-desk or shared computer: press Install on this device, install, then sign out when the page offers it.",
    "Install links list: see who opened each link and cancel any link with Revoke. A cancelled or expired link cannot install anything.",
    "Devices list: see which app is installed where, the last person who opened it and when it was last seen.",
    "A person leaves, or a phone is lost: suspend their login in Team. The app on that device signs out and clears its saved data the next time it reaches the internet. Removing a device from the Devices list only tidies the list.",
  ],
  rules: [
    "Installing an app never gives anyone access. Their login and department decide what they can see.",
    "Admins and owners can open every department's pages in any app.",
    "Without signal, staff keep using the same screens. Check-in, check-out, room assignment, cash and card-machine payments and orders are saved on the device, marked Not synced yet, and sent when the signal returns. Refunds always need a connection.",
    "A saved action that clashes with what happened meanwhile, or that is older than its time limit, goes to Needs attention for a lead to approve or drop. Nothing is lost silently.",
    "Unsent offline actions belong to the person who made them and are sent only when that person is signed in. Signing out with unsent changes warns first and shows the count.",
    "Staff should set a PIN: the screen only locks itself after quiet time for people who have one.",
  ],
};

export const DESKTOP_FRONT_DESK = {
  title: "Front-desk computer: start on sign-in and window",
  steps: [
    "Install XYVOO RECEPTION on the computer (see Windows or Mac above).",
    "Windows, Edge: open edge://apps, choose the app, and switch on Auto-start at device sign-in.",
    "Windows, Chrome: open chrome://apps, right-click the app, and choose Start app when you sign in (shown on recent Chrome versions).",
    "Mac: right-click the app's Dock icon, then Options, then Open at Login.",
    "Open the app once after setting this and let it finish loading, so it is ready the next time the computer starts.",
  ],
  window: [
    "Opening the app again brings the window that is already open to the front instead of making a second one.",
    "The window opens at the size and place you last left it. Maximise it on the front-desk screen once.",
    "Press F11 for full screen during a busy shift. Press F11 again to leave it.",
  ],
};
