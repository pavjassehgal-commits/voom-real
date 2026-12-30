/**
 * What is in the clips that already exist. The heads were measured on a Mac with
 * its own face finder; the bottle and the rest were noted by looking at every
 * quarter second beside the real photo. They stand in for the live checker in
 * free runs. They say nothing about how well the live checker sees.
 */
import type { ClipReview } from "./footage.ts";

export const RECORDED: Record<string, ClipReview> = {
  "ritual1.mp4": {
    seconds: 6,
    faces: [{from: 0, to: 0.5, box: [37, 23, 30, 21]}, {from: 0.5, to: 1.0, box: [38, 23, 30, 21]}, {from: 1.0, to: 1.5, box: [39, 24, 29, 20]}, {from: 1.5, to: 2.0, box: [38, 24, 30, 20]}, {from: 2.0, to: 2.5, box: [36, 24, 29, 21]}, {from: 2.5, to: 3.0, box: [36, 24, 30, 22]}, {from: 3.0, to: 3.5, box: [37, 24, 30, 22]}, {from: 3.5, to: 4.0, box: [37, 23, 29, 20]}, {from: 4.0, to: 4.5, box: [37, 23, 31, 21]}, {from: 4.5, to: 5.0, box: [38, 24, 30, 21]}, {from: 5.0, to: 5.5, box: [35, 25, 29, 20]}, {from: 5.5, to: 6.02, box: [35, 25, 27, 20]}],
    product: [{from: 0, to: 0.55, state: "right", box: [28, 45, 25, 41]}, {from: 0.55, to: 0.95, state: "wrong", box: [28, 32, 27, 28], why: "the lettering smears into marks that aren't letters"}, {from: 0.95, to: 1.4, state: "wrong", box: [32, 42, 26, 39], why: "the lid shrinks to a small knob and the lettering changes"}, {from: 1.4, to: 2.2, state: "wrong", box: [33, 52, 32, 36], why: "the handle is gone and the lettering says Tumble with a mark that isn't on the bottle"}, {from: 2.2, to: 3.2, state: "wrong", box: [42, 56, 26, 31], why: "the lid is a plain metal cap with no handle, and the lettering says Tumble with a mark that isn't on the bottle"}, {from: 3.2, to: 4.5, state: "wrong", box: [20, 38, 38, 42], why: "the lid is a plain metal cap with no handle, and the lettering says Tumble with a mark that isn't on the bottle"}, {from: 4.5, to: 6, state: "wrong", box: [20, 48, 48, 52], why: "the lid is a plain metal cap with no handle, and the lettering says Tumble with a mark that isn't on the bottle; a second bottle appears in the sink"}],
    glitches: [],
    said: [{line: "You do this.", from: 0, to: 0.61, whole: true}, {line: "Screw it shut.", from: 1.17, to: 1.96, whole: true}, {line: "Over the sink.", from: 2.52, to: 3.31, whole: true}, {line: "Shake.", from: 3.97, to: 4.36, whole: true}],
    moments: [],
  },
  "ritual2.mp4": {
    seconds: 6,
    faces: [{from: 0, to: 0.5, box: [38, 24, 23, 16]}, {from: 0.5, to: 1.0, box: [36, 23, 28, 20]}, {from: 1.0, to: 1.5, box: [39, 25, 26, 18]}, {from: 1.5, to: 2.0, box: [39, 23, 27, 20]}, {from: 2.0, to: 2.5, box: [39, 24, 27, 20]}, {from: 2.5, to: 3.0, box: [35, 23, 28, 20]}, {from: 3.0, to: 3.5, box: [34, 24, 27, 19]}, {from: 3.5, to: 4.0, box: [38, 25, 25, 18]}, {from: 4.0, to: 4.5, box: [38, 23, 27, 20]}, {from: 4.5, to: 5.0, box: [39, 26, 24, 16]}, {from: 5.0, to: 5.5, box: [37, 26, 23, 16]}, {from: 5.5, to: 6.02, box: [31, 26, 29, 20]}],
    product: [{from: 0, to: 0.72, state: "right", box: [20, 19, 22, 28]}, {from: 0.72, to: 1.4, state: "wrong", box: [18, 23, 34, 44], why: "the lid bulges and the lettering breaks up"}, {from: 1.4, to: 2.2, state: "wrong", box: [22, 24, 32, 42], why: "it has a lid at both ends"}, {from: 2.2, to: 6, state: "wrong", box: [32, 42, 31, 29], why: "it has grown a second handle on its side"}],
    glitches: [],
    said: [{line: "Check underneath.", from: 0.17, to: 0.91, whole: true}, {line: "Shake again.", from: 1.62, to: 2.41, whole: true}, {line: "Now carry it bolt upright.", from: 2.57, to: 4.06, whole: true}, {line: "All day.", from: 4.62, to: 5.31, whole: true}],
    moments: [],
  },
  "bag.mp4": {
    seconds: 8,
    faces: [{from: 0, to: 0.5, box: [37, 25, 29, 20]}, {from: 0.5, to: 1.0, box: [38, 25, 29, 20]}, {from: 1.0, to: 1.5, box: [39, 26, 29, 21]}, {from: 1.5, to: 2.0, box: [38, 24, 31, 22]}, {from: 2.0, to: 2.5, box: [38, 24, 29, 21]}, {from: 2.5, to: 3.0, box: [40, 25, 28, 21]}, {from: 3.0, to: 3.5, box: [38, 23, 29, 21]}, {from: 3.5, to: 4.0, box: [37, 22, 28, 20]}, {from: 4.0, to: 4.5, box: [37, 22, 29, 20]}, {from: 4.5, to: 5.0, box: [42, 24, 26, 18]}, {from: 5.0, to: 5.5, box: [34, 26, 25, 16]}, {from: 5.5, to: 6.0, box: [34, 28, 18, 16]}, {from: 6.0, to: 6.5, box: [36, 26, 23, 16]}, {from: 6.5, to: 7.0, box: [38, 26, 25, 16]}, {from: 7.0, to: 8.02, box: [37, 26, 23, 16]}],
    product: [{from: 0, to: 1.74, state: "right", box: [71, 67, 19, 32]}, {from: 1.74, to: 2.2, state: "wrong", box: [60, 47, 32, 34], why: "the lettering breaks up as it is lifted"}, {from: 2.2, to: 2.6, state: "wrong", box: [36, 34, 34, 31], why: "the lettering is unreadable marks"}, {from: 2.6, to: 3.06, state: "wrong", box: [36, 50, 18, 19], why: "the lettering is unreadable marks"}, {from: 3.06, to: 8, state: "absent"}],
    glitches: [{from: 4.55, to: 5.75, what: "the bag turns see-through and a second bag fades in", box: [0, 58, 78, 42]}],
    said: [{line: "You can stop now.", from: 3.77, to: 5.16, whole: true}],
    moments: [{what: "Head first, right beside it, no check.", seen: false, why: "the bottle goes in the right way up"}, {what: "Hold on the upside-down bottle and make the promise.", seen: false, why: "no part of the bottle sticks out of the bag"}],
  },
  "tumble_lite.mp4": {
    seconds: 8,
    faces: [{from: 0, to: 0.5, box: [34, 21, 46, 33]}, {from: 0.5, to: 1.0, box: [34, 21, 47, 33]}, {from: 1.0, to: 1.5, box: [31, 21, 46, 33]}, {from: 1.5, to: 2.0, box: [33, 22, 45, 31]}, {from: 2.0, to: 2.5, box: [37, 23, 45, 32]}, {from: 2.5, to: 3.0, box: [39, 26, 42, 31]}, {from: 3.0, to: 3.5, box: [41, 29, 40, 28]}, {from: 3.5, to: 4.0, box: [42, 29, 39, 28]}, {from: 4.0, to: 4.5, box: [41, 26, 42, 31]}, {from: 4.5, to: 5.0, box: [35, 23, 49, 31]}, {from: 5.0, to: 5.5, box: [27, 24, 45, 31]}, {from: 5.5, to: 6.0, box: [26, 20, 50, 35]}, {from: 6.0, to: 6.5, box: [33, 18, 48, 36]}, {from: 6.5, to: 7.0, box: [31, 19, 49, 36]}, {from: 7.0, to: 7.5, box: [24, 24, 47, 31]}, {from: 7.5, to: 8.02, box: [22, 27, 38, 28]}],
    product: [{from: 0, to: 0.85, state: "right", box: [19, 35, 24, 38]}, {from: 0.85, to: 1.65, state: "wrong", box: [18, 36, 33, 34], why: "the handle folds sideways and the lettering smears"}, {from: 1.65, to: 2.1, state: "wrong", box: [0, 38, 60, 34], why: "the lettering breaks up as it is turned"}, {from: 2.1, to: 4.15, state: "right", box: [13, 35, 48, 33]}, {from: 4.15, to: 4.5, state: "wrong", box: [0, 46, 62, 22], why: "the lettering breaks up as it is turned back"}, {from: 4.5, to: 4.9, state: "wrong", box: [10, 42, 34, 38], why: "the lettering is unreadable marks"}, {from: 4.9, to: 5.5, state: "wrong", box: [0, 57, 24, 33], why: "the lettering is unreadable marks"}, {from: 5.5, to: 8, state: "unsure", box: [0, 64, 20, 22], why: "only a corner of the lid can be seen"}],
    glitches: [],
    said: [{line: "This is full. This shirt is white.", from: 0, to: 2.06, whole: true}, {line: "And", from: 4.62, to: 5.36, whole: true}, {line: "I'm not even nervous.", from: 5.82, to: 7.66, whole: true}],
    moments: [],
  },
  "cafe_post2_B.mp4": {
    seconds: 6,
    faces: [],
    product: [{from: 0, to: 1.4, state: "right", box: [46, 63, 31, 18]}, {from: 1.4, to: 1.9, state: "right", box: [45, 57, 33, 19]}, {from: 1.9, to: 2.4, state: "right", box: [40, 48, 39, 19]}, {from: 2.4, to: 2.9, state: "right", box: [39, 42, 39, 15]}, {from: 2.9, to: 3.4, state: "right", box: [28, 37, 50, 18]}, {from: 3.4, to: 3.9, state: "right", box: [25, 38, 54, 22]}, {from: 3.9, to: 6, state: "right", box: [26, 38, 61, 26]}],
    glitches: [],
    said: [],
    moments: [],
  },
  "cafe_post2_A.mp4": {
    seconds: 6,
    faces: [{from: 0, to: 1, box: [10, 37, 14, 9]}, {from: 1, to: 3, box: [12, 36, 18, 9]}, {from: 3, to: 4, box: [26, 37, 28, 10]}, {from: 4, to: 5, box: [42, 37, 34, 10]}, {from: 5, to: 6, box: [58, 37, 40, 11]}],
    product: [{from: 0, to: 3, state: "right", box: [16, 68, 42, 14]}, {from: 3, to: 3.6, state: "right", box: [30, 66, 48, 18]}, {from: 3.6, to: 4.1, state: "right", box: [50, 66, 50, 22]}, {from: 4.1, to: 4.75, state: "right", box: [62, 76, 38, 22]}, {from: 4.75, to: 6, state: "absent"}],
    glitches: [{from: 0, to: 3.9, what: "the cup has latte art, which the owner never shows", box: [58, 68, 42, 22]}],
    said: [],
    moments: [],
  },
};
