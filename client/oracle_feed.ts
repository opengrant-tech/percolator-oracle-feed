// percolator-oracle-feed client (devnet): create + init a FEED_CUSTOM account, then write a price.
// Run: node client/oracle_feed.ts  (requires @solana/kit >= 8.6)
// Keys: ORACLE_KEY_DIR (default ~/.config/percolator-oracle) with authority.json and feed.json
import {
  AccountRole, addSignersToTransactionMessage, address, appendTransactionMessageInstructions, createKeyPairSignerFromBytes,
  createSolanaRpc, createTransactionMessage, getAddressEncoder, getBase64EncodedWireTransaction, pipe,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners, type Instruction, type KeyPairSigner, type TransactionSigner,
} from '@solana/kit';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const RPC_URL = process.env.RPC_URL ?? 'https://api.devnet.solana.com';
const PROGRAM_ID = address('6fYw9WYLK76Z9gmwam835F5cUCkqsQG2GZM5gJK9ZMPf');
const SYSTEM = address('11111111111111111111111111111111');
const CLOCK = address('SysvarC1ock11111111111111111111111111111111');
const PYTH_SOL_USD = '0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d'; // SOL/USD

const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
const u64 = (n: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, n, true); return b; };
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out;
};
const key = (tag: number, ...rest: Uint8Array[]): Instruction => ({ programAddress: PROGRAM_ID, data: cat(new Uint8Array([tag]), ...rest), accounts: [] });

const rpc = createSolanaRpc(RPC_URL);

const KEY_DIR = process.env.ORACLE_KEY_DIR ?? join(homedir(), '.config', 'percolator-oracle');
async function loadSigner(p: string): Promise<KeyPairSigner> {
  const bytes = Uint8Array.from(JSON.parse(readFileSync(p, 'utf8')));
  return await createKeyPairSignerFromBytes(bytes);
}

async function send(ixs: Instruction[], feePayer: TransactionSigner, extra: TransactionSigner[] = []): Promise<string> {
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
    (m) => (extra.length ? addSignersToTransactionMessage(extra, m) : m),
  );
  const signed = await signTransactionMessageWithSigners(msg);
  const sig = await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed' }).send();
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 800));
    const st = await rpc.getSignatureStatuses([sig]).send();
    const v = (st as any).value?.[0];
    if (v?.err) throw new Error('tx failed ' + JSON.stringify(v.err));
    if (v && (v.confirmationStatus === 'confirmed' || v.confirmationStatus === 'finalized')) return sig;
  }
  return sig;
}

const authority = await loadSigner(join(KEY_DIR, 'authority.json'));
const feed = await loadSigner(join(KEY_DIR, 'feed.json'));
console.log('authority', authority.address, 'feed', feed.address);

// 1) create account (64 bytes, owned by program) + init, in one tx
const existing = await rpc.getAccountInfo(feed.address, { encoding: 'base64' }).send();
if (!existing.value) {
  const rent = await rpc.getMinimumBalanceForRentExemption(64n).send();
  const createIx: Instruction = {
    programAddress: SYSTEM,
    accounts: [
      { address: authority.address, role: AccountRole.WRITABLE_SIGNER },
      { address: feed.address, role: AccountRole.WRITABLE_SIGNER },
    ],
    data: cat(u32(0), u64(rent as bigint), u64(64n), getAddressEncoder().encode(PROGRAM_ID)),
  };
  const initIx: Instruction = {
    programAddress: PROGRAM_ID, data: new Uint8Array([0]),
    accounts: [
      { address: authority.address, role: AccountRole.READONLY_SIGNER },
      { address: feed.address, role: AccountRole.WRITABLE },
    ],
  };
  const sig = await send([createIx, initIx], authority, [feed]);
  console.log('created+init sig', sig);
} else {
  console.log('feed account already exists');
}

// 2) fetch SOL/USD from Jupiter Price API and write it (E6)
const jj = await (await fetch('https://lite-api.jup.ag/price/v3?ids=So11111111111111111111111111111111111111112')).json() as any;
const usd = Number(jj['So11111111111111111111111111111111111111112']?.usdPrice);
if (!usd || !Number.isFinite(usd)) throw new Error('no jupiter price: ' + JSON.stringify(jj).slice(0, 200));
const priceE6 = BigInt(Math.round(usd * 1e6));
const confE6 = priceE6 / 1000n; // 0.1% confidence (well inside Percolator's maxConf bps)
console.log('jupiter SOL/USD', usd, '-> E6 price', priceE6.toString(), 'conf', confE6.toString());

const writeIx: Instruction = {
  programAddress: PROGRAM_ID,
  data: cat(new Uint8Array([1]), u64(priceE6), u64(confE6)),
  accounts: [
    { address: authority.address, role: AccountRole.READONLY_SIGNER },
    { address: feed.address, role: AccountRole.WRITABLE },
    { address: CLOCK, role: AccountRole.READONLY },
  ],
};
const sig2 = await send([writeIx], authority);
console.log('write sig', sig2);

// 3) read back
const acc = await rpc.getAccountInfo(feed.address, { encoding: 'base64' }).send();
const raw = Buffer.from((acc.value as any).data[0], 'base64');
console.log('feed data len', raw.length, 'magic', raw.subarray(0, 4).toString('latin1'),
  'price', raw.readBigUInt64LE(8).toString(), 'conf', raw.readBigUInt64LE(16).toString(),
  'publishSlot', raw.readBigUInt64LE(24).toString());
console.log('owner', acc.value!.owner, 'lamports', acc.value!.lamports);
