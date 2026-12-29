# Machine learning

Most of this project is measurement and classical computer vision. This page says where models are used, where they are not,
and how their answers are kept honest.

| Task                             | Method                                           | Trained model? |
| -------------------------------- | ------------------------------------------------ | -------------- |
| Shots                            | Adaptive threshold on picture change             | No             |
| Camera movement                  | Tracked points and a RANSAC fit                  | No             |
| Following a subject              | Detail and movement, dynamic programming         | No             |
| Replayed moments and drops       | Statistics on viewer counts                      | No             |
| Captions                         | faster-whisper, on the server itself             | Yes, optional  |
| Similar films                    | Cohere embeddings, or word vectors without a key | Optional       |
| Copilot, explanations, summaries | A language model on Groq, or fixed rules         | Optional       |

## The copilot

```mermaid
flowchart LR
  Q[Question] --> M[Model]
  M -- chooses tools --> T[Fixed tools]
  T -- facts --> M
  M -- answer --> C{Every number<br/>in the facts?}
  C -- yes --> A[Answer with evidence]
  C -- no, first time --> M
  C -- no, again --> R[Fixed sentences<br/>from the facts]
```

- The model picks from a short list of tools with checked parameters. It cannot run SQL, code or commands.
- Each fact has a kind. **Measured** is what viewers did, **verified** was read from the file, and **possible** is an
  explanation that nobody has confirmed.
- [`unsupported()`](../packages/analytics/src/grounding.ts) finds every number in the answer and looks for it in the facts,
  allowing for rounding and percentages. One unknown number sends the answer back once. If that does not help, fixed
  sentences replace it.
- The page shows the evidence, and says whether a model or the rules wrote the text.

**What this does not catch:** a real number used for the wrong thing, or a false sentence without a number. That is why the
evidence is always shown.

## Replayed moments

A second counts as a spike when it was played clearly more than the seconds around it. The usual level pairs each second
before with the one the same distance after, so the slope that every audience has cancels out. The spread is at least the
square root of the level, because counts vary about that much by chance. So ten viewers cannot produce a spike that needs a
thousand.

These numbers show _that_ people replayed a moment, not why, and they predict nothing.

## Why there is no trained model for scenes or quality

There is no labelled archive here to train or test one. The rules can be explained to an editor, and their errors can be
measured on planted defects. For dissolves and clipped sound, where the rules are weakest, a small trained model is the next
thing to try.
