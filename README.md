# Gummies

A procedural creature lab. Every critter is grown from a seed: blobby SDF
primitives blended into one seamless toon-shaded body, meshed once at spawn,
then brought to life with fully procedural animation. No 3D assets, no
keyframes, no textures.

inspiration: https://www.reddit.com/r/aigamedev/comments/1umiurs/fable_5_just_oneshot_crazy_cool_procedural/

## Run it

```
npm install
npm run dev
```

The dev server binds to all interfaces (`host: true` in vite.config.js) on
port 5199, so you can open it from a phone or tablet on the same network:
Vite prints the Network URL on startup (something like
`http://192.168.x.x:5199/`). If another device cannot reach it, allow
incoming connections for Node when macOS asks.

### Install to the home screen

The app ships a web manifest, home screen icons and the iOS standalone meta
tags, so saved to a home screen it launches fullscreen with no address bar
or browser chrome.

- iOS: open the Network URL in Safari, Share, then "Add to Home Screen".
  Works over plain http on the local network.
- Android: Chrome menu, "Add to Home screen". True fullscreen install
  requires a secure context, so over plain LAN http Android still opens it
  in the browser; serve over https (or a tunnel) if you need chromeless
  there.

Icons are generated (a 2D SDF render, same smooth-min math as the
creatures): `npm run icons` rewrites `public/icons/`.

Click a critter to reroll it. Space (or the big button) grows a new batch.
Chips force a body plan: biped, quad, bug, hopper, flyer.

## How it works

- **Seamless bodies**: each creature is a set of spheres, capsules and round
  cones combined with a smooth-min SDF. Surface Nets mesh it once at spawn;
  normals come from the SDF gradient so the primitives read as one squishy
  body. Crevice ambient occlusion and palette colors are baked into vertices.
- **Auto-skinning**: every SDF part is tagged with a bone. Skin weights fall
  out of the same per-part distances used for blending, so the baked mesh
  deforms like a hand-rigged one.
- **Procedural animation**: distance-triggered gaits + analytic two-bone IK
  for any number of legs, ballistic squash-and-stretch hops for the legless,
  wing-flap hover with banking for flyers, plus spring-driven ears, tails,
  arms, blinks and head glances.
- **Mobile budget**: a creature costs one skinned draw call plus an inverted
  hull outline. No shadow maps (banded blob shadows), no post-processing,
  adaptive pixel ratio.

Made with Three.js + Vite. Sounds are synthesized in WebAudio.
# gummies
