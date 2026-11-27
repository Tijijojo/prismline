# PRISMLINE

An original lane-based 3D rhythm game built with Three.js: 4 original procedurally generated songs, 5 difficulties each.
It's static HTML/JS with no build step, so it runs on GitHub Pages as is.

## Play locally

```bash
node tools/serve.mjs
```

Then open http://localhost:8137

## Publish on GitHub Pages

1. Create an empty repository on GitHub (for example `prismline`). The free plan requires it to be **Public**.
2. Push this folder to it:
   ```bash
   git remote add origin https://github.com/<your-username>/prismline.git
   git branch -M main
   git push -u origin main
   ```
3. On GitHub, go to **Settings → Pages**, set Source to "Deploy from a branch", pick Branch `main` with folder `/ (root)`, and click Save.
4. A few minutes later it's live at `https://<your-username>.github.io/prismline/`.

## Playing on iPad

- Open the GitHub Pages URL in Safari. It plays in landscape or portrait.
- In Safari, choose Share → **Add to Home Screen**. Opening it from the home screen runs it fullscreen with no address bar.
- Sound plays even with the silent switch on (iPadOS 16.4 or later).
- On touch devices, graphics quality defaults to "medium". You can change it in Settings.
- Notes are hit by touch. Flicks are a quick swipe. Holds are held with your finger following the band.

## Keyboard (PC)

The game shows the keys on screen. Space or an arrow key is for flicks.
