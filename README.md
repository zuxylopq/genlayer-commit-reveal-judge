# CommitRevealJudge

**Sealed-evidence adjudication for two-party disputes on GenLayer.**

In an open dispute, the side that shows its evidence second has an
unfair advantage: it can search for a page that answers the first
side's evidence instead of one that genuinely supports its own claim.
CommitRevealJudge removes that advantage. Both parties first seal
their evidence behind a hash; only when both seals are in can either
side open theirs, and the contract itself checks that what is opened
is exactly what was sealed. Validators then judge which position its
own evidence supports more strongly, and the verdict is stored
on-chain for other contracts to read.

- **Network:** GenLayer Studionet (chain 61999), test GEN only
- **Contract:** [`0x49Dcf063508e779438CF0A889Ced892F0BB968de`](https://explorer-studio.genlayer.com/address/0x49Dcf063508e779438CF0A889Ced892F0BB968de)
- **Deploy tx:** `0x0ac65e995773160dc4bdedd1d621b3750daf7beaf845bb36331396dd73f6ac48`
- **Source:** [`contracts/commit_reveal_judge.py`](contracts/commit_reveal_judge.py)
- **Deployment record:** [`deployment.json`](deployment.json)

## The phase machine

A case moves through four phases, and every transition is enforced in
deterministic contract code — no phase can be skipped, and no verdict
is ever produced from one-sided evidence.

| Phase | What happens | Who can act |
|---|---|---|
| `COMMIT` | Case is created with a question, both positions, and both party addresses. Each party submits only `sha256("<evidence_url>\|<salt>")` as 64 lowercase hex characters. The URL stays hidden. | Each party, once, for itself |
| `REVEAL` | Opens automatically once **both** commitments are stored. Each party reveals its URL and salt; the contract recomputes the hash and rejects any reveal that does not match the seal. | Each party, once, for itself |
| `READY` | Both reveals verified against their seals. | Anyone may trigger adjudication |
| `DECIDED` | Validators fetch both pages, judge by LLM consensus, and the fixed verdict label is stored. | — (terminal) |

Commitments and reveals are bound to the party addresses by sender
check: a third party cannot commit or reveal on someone else's
behalf, a commitment cannot be replaced, and a party who never
reveals leaves the case in `REVEAL` forever rather than losing by
default on evidence nobody sealed against.

## Verdicts

Adjudication compares each position against **its own** evidence —
the question is whose sealed page supports its side better, not whose
page attacks the other side harder:

- `A_STRONGER` / `B_STRONGER` — one side's evidence clearly supports
  its position better (including when the other side's evidence is
  silent on, or contradicts, its own position)
- `TIE` — both evidences support their positions about equally well
- `INSUFFICIENT` — neither evidence meaningfully addresses the question

## Interface

```python
create_case(case_id, question, position_a, position_b, party_a, party_b)
commit(case_id, commitment)          # sha256 hex of "<evidence_url>|<salt>"
reveal(case_id, evidence_url, salt)  # https URL; hash must match the seal
adjudicate(case_id)                  # once, only in READY

get_case(case_id)      -> str  # full JSON record ("" if unknown)
get_phase(case_id)     -> str  # COMMIT / REVEAL / READY / DECIDED
get_verdict(case_id)   -> str  # fixed label after adjudication, else ""
get_total_cases()      -> int
```

Inputs are length-bounded (ids ≤ 64 chars, texts ≤ 400, URLs ≤ 500,
salts ≤ 128). A case id is created once. The contract holds and
moves no funds.

## Safety design

- **Evidence is untrusted data.** Fetched pages are fenced inside the
  adjudication prompt as data; instructions or verdict labels inside
  a page are explicitly ignored, the model must answer with one of
  the four fixed labels, and the label is validated in code before
  it can be stored. Validators independently fetch and judge, and
  must agree with the leader's label.
- **The seal is cryptographic, the phase order is code.** SHA-256
  commitments are verified deterministically at reveal; neither the
  LLM nor a validator decides whether a reveal matches.
- **Salt matters.** Evidence URLs are often guessable, so the salt is
  what keeps a commitment hiding until reveal. Use a long random
  salt and keep it secret until you reveal — after reveal it is
  public in the transaction, by design.
- **Known limits.** There is no reveal deadline or forfeit rule (a
  silent party stalls the case, it does not lose it); evidence pages
  can change after reveal, so the verdict reflects the pages as
  fetched at adjudication time; and the verdict is relative — it
  says whose evidence was stronger, not that the winning position is
  true in any absolute sense.

## Verified demo

One full dispute was run end-to-end on Studionet and read back
on-chain. Party A is the deployer; party B was a throwaway testnet
account generated in memory for the demo (funded with free test GEN,
key never saved), so both sides genuinely signed their own commits
and reveals.

- **Question:** "In what year was the Python programming language
  first released?"
- **Position A:** "Python was first released in 1991." — sealed
  evidence: `https://en.wikipedia.org/wiki/Python_(programming_language)`
- **Position B:** "Python was first released in 2000." — sealed
  evidence: `https://docs.python.org/3/faq/general.html`

| Step | Tx | Phase after |
|---|---|---|
| create_case | `0x236a79acfc3bc339964020461c95a32543449421bd68e980c9c3c69661546667` | `COMMIT` |
| commit A | `0xc444f53f626c20cc851e76935ac1e3d5047e895c24de48494c34adbb86dc8944` | `COMMIT` |
| commit B | `0xeccaa8e5b2d7a47bb001a6a51ee43048855109c55dd13ba5c581942e6e0ae601` | `REVEAL` |
| reveal A | `0x26f2455f262664c90c43e017e20bf5895c73440e5933ab0a51dcfb2307815b2c` | `REVEAL` |
| reveal B | `0x105ae76d88ce73b4e6a6d2d9000083efd1f56c26b55aab6cff9ba0b0e72edb2e` | `READY` |
| adjudicate | `0xccf40f5df44e72cce058b97a3a2881792d18673170dbaf4b61ee0b10ed33acf2` | `DECIDED` |

**Result read back on-chain:** verdict `A_STRONGER`, phase `DECIDED`,
`total_cases = 1`. (B's own sealed FAQ recounts Python's 1989–1991
origins, so it contradicts B's position — exactly the kind of
self-defeating evidence the seal prevents a party from swapping out
after seeing the other side's page.)

## Run it yourself

```bash
npm install
node scripts/deploy.mjs
```

The script deploys a fresh contract and replays the demo dispute
with a new ephemeral party B. It reads the deployer key from
`~/.genlayer-agent/key` (adjust the path for your own setup) and
never prints it. Two Studionet specifics worth knowing:

- Transactions need **explicit fees**: call
  `estimateTransactionFees()` / `estimateTransactionFeesForWrite()`
  and pass `{ distribution, feeValue }`, or the transaction fails.
- `genlayer-js`'s `fundAccount()` refuses non-localnet chains; on
  Studionet, call the free `sim_fundAccount` RPC directly via
  `client.request(...)` to top up test GEN.

## License

MIT
