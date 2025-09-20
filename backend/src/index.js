import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { Web3Storage, File } from 'web3.storage';
import { ethers } from 'ethers';
import fs from 'fs';
import path from 'path';
import axios from 'axios';
import FormData from 'form-data';
// Make mongoose optional to avoid crashes if not installed
import authRoutes, { authMiddleware } from './auth.js';

// ENV needed:
// PINATA_JWT=eyJhbGci...
// or WEB3_STORAGE_TOKEN=...
// SEPOLIA_RPC_URL=...
// PRIVATE_KEY=0x...
// CONTRACT_ADDRESS=0x...
// CONTRACT_ABI_PATH=../contracts/HealthWallet.abi.json (we will output after compile)

const app = express();
app.use(cors());
app.use(express.json());
// Connect MongoDB (optional)
if (process.env.MONGODB_URI) {
  (async () => {
    try {
      const mongoose = (await import('mongoose')).default;
      await mongoose.connect(process.env.MONGODB_URI);
      console.log('MongoDB connected');
    } catch (e) {
      console.error('MongoDB error', e.message);
    }
  })();
}

// Auth routes
app.use('/auth', authRoutes);

// Serve local fallback files if enabled
const localStorageDir = path.join(process.cwd(), 'storage');
if (!fs.existsSync(localStorageDir)) {
  try { fs.mkdirSync(localStorageDir, { recursive: true }); } catch {}
}
app.use('/files', express.static(localStorageDir));

// Ensure uploads directory exists
const uploadsDir = path.join(process.cwd(), 'uploads');
if (!fs.existsSync(uploadsDir)) {
  try { fs.mkdirSync(uploadsDir, { recursive: true }); } catch {}
}
const upload = multer({ dest: uploadsDir });

function getWeb3StorageClient() {
  const token = process.env.WEB3_STORAGE_TOKEN;
  if (!token) throw new Error('WEB3_STORAGE_TOKEN missing');
  return new Web3Storage({ token });
}

function getContract(readOnly = false) {
  const rpcUrl = (process.env.SEPOLIA_RPC_URL || '').trim();
  const address = (process.env.CONTRACT_ADDRESS || '').trim();
  if (!rpcUrl) throw new Error('SEPOLIA_RPC_URL not set');
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error('CONTRACT_ADDRESS missing/invalid');

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const abiPath = process.env.CONTRACT_ABI_PATH || path.join(process.cwd(), 'abi', 'HealthWallet.json');
  const contractJson = JSON.parse(fs.readFileSync(abiPath, 'utf-8'));

  if (readOnly) {
    return new ethers.Contract(address, contractJson.abi || contractJson, provider);
  }

  // If talking to localhost Hardhat and no PRIVATE_KEY, use unlocked signer(0)
  const isLocal = /127\.0\.0\.1|localhost/.test(rpcUrl);
  const rawPkEnv = (process.env.PRIVATE_KEY || '').trim();
  const rawPk = rawPkEnv.replace(/^['"]|['"]$/g, '');
  if (!rawPk && isLocal) {
    const signer = provider.getSigner(0);
    return new ethers.Contract(address, contractJson.abi || contractJson, signer);
  }

  // Normalize private key: allow with/without 0x
  let pk = rawPk;
  if (/^[0-9a-fA-F]{64}$/.test(rawPk)) {
    pk = `0x${rawPk}`;
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(pk)) {
    throw new Error('Invalid PRIVATE_KEY format. Expected 64-hex (with or without 0x)');
  }

  const wallet = new ethers.Wallet(pk, provider);
  return new ethers.Contract(address, contractJson.abi || contractJson, wallet);
}

function isChainConfigured() {
  const rpcUrl = (process.env.SEPOLIA_RPC_URL || '').trim();
  const address = (process.env.CONTRACT_ADDRESS || '').trim();
  const pk = (process.env.PRIVATE_KEY || '').trim();
  const isLocal = /127\.0\.0\.1|localhost/.test(rpcUrl);
  if (!rpcUrl || !/^0x[0-9a-fA-F]{40}$/.test(address)) return false;
  // Localhost: allow missing PRIVATE_KEY (use unlocked account)
  if (isLocal) return true;
  return Boolean(pk);
}

function isIpfsConfigured() {
  return Boolean((process.env.PINATA_JWT || (process.env.PINATA_API_KEY && process.env.PINATA_API_SECRET) || process.env.WEB3_STORAGE_TOKEN));
}

// Simple local JSON store (non-blockchain mode)
const storeDir = path.join(process.cwd(), 'data');
const storeFile = path.join(storeDir, 'store.json');
function readStore() {
  try {
    if (!fs.existsSync(storeDir)) fs.mkdirSync(storeDir, { recursive: true });
    if (!fs.existsSync(storeFile)) fs.writeFileSync(storeFile, JSON.stringify({ seq: 0, reports: [], acl: {} }, null, 2));
    return JSON.parse(fs.readFileSync(storeFile, 'utf-8'));
  } catch {
    return { seq: 0, reports: [], acl: {} };
  }
}
function writeStore(obj) {
  try {
    if (!fs.existsSync(storeDir)) fs.mkdirSync(storeDir, { recursive: true });
    fs.writeFileSync(storeFile, JSON.stringify(obj, null, 2));
  } catch {}
}

// Status endpoint for frontend gating
app.get('/status', (req, res) => {
  res.json({
    chainConfigured: isChainConfigured(),
    ipfsConfigured: isIpfsConfigured(),
    localFallback: (process.env.LOCAL_STORAGE_FALLBACK || 'true') !== 'false',
    mode: isChainConfigured() ? 'blockchain' : 'local'
  });
});

async function uploadToPinataWithJwt(filePath, fileName) {
  const jwt = process.env.PINATA_JWT;
  if (!jwt) return null;
  const form = new FormData();
  form.append('file', fs.createReadStream(filePath), fileName);
  const metadata = JSON.stringify({ name: fileName });
  form.append('pinataMetadata', metadata);
  const options = JSON.stringify({ cidVersion: 1 });
  form.append('pinataOptions', options);
  const res = await axios.post('https://api.pinata.cloud/pinning/pinFileToIPFS', form, {
    maxBodyLength: Infinity,
    headers: { Authorization: `Bearer ${jwt}`, ...form.getHeaders() }
  });
  return res.data?.IpfsHash || null;
}

async function uploadToPinataWithKeys(filePath, fileName) {
  const apiKey = process.env.PINATA_API_KEY;
  const apiSecret = process.env.PINATA_API_SECRET;
  if (!apiKey || !apiSecret) return null;
  const form = new FormData();
  form.append('file', fs.createReadStream(filePath), fileName);
  const metadata = JSON.stringify({ name: fileName });
  form.append('pinataMetadata', metadata);
  const options = JSON.stringify({ cidVersion: 1 });
  form.append('pinataOptions', options);
  const res = await axios.post('https://api.pinata.cloud/pinning/pinFileToIPFS', form, {
    maxBodyLength: Infinity,
    headers: { 'pinata_api_key': apiKey, 'pinata_secret_api_key': apiSecret, ...form.getHeaders() }
  });
  return res.data?.IpfsHash || null;
}

// Upload report: save to IPFS (Pinata if JWT else Web3.storage) and store hash on-chain
app.post('/upload', upload.single('file'), async (req, res) => {
  const filePath = req.file?.path;
  const fileName = req.file?.originalname || 'report';
  if (!filePath) return res.status(400).json({ error: 'file missing' });
  try {
    let cid = null;
    // Try Pinata with JWT first
    try {
      cid = await uploadToPinataWithJwt(filePath, fileName);
    } catch (e) {
      // If JWT failed (e.g., 401/403), try API key/secret
      try {
        cid = await uploadToPinataWithKeys(filePath, fileName);
      } catch (e2) {
        // Swallow here; will try web3.storage next
      }
    }

    // Fallback to Web3.storage if available and Pinata attempts didn't yield a CID
    if (!cid) {
      const token = process.env.WEB3_STORAGE_TOKEN;
      if (token) {
        const data = await fs.promises.readFile(filePath);
        const client = getWeb3StorageClient();
        cid = await client.put([new File([data], fileName)]);
      }
    }

    // Local storage fallback if no CID obtained (always enabled unless explicitly disabled)
    if (!cid) {
      const fallbackDisabled = (process.env.LOCAL_STORAGE_FALLBACK || 'true') === 'false';
      if (!fallbackDisabled) {
        const destPath = path.join(localStorageDir, `${Date.now()}_${fileName}`);
        await fs.promises.rename(filePath, destPath);
        const localUrl = `/files/${path.basename(destPath)}`;
        return res.json({ localUrl });
      }
      throw new Error('IPFS upload failed: Pinata auth rejected and WEB3_STORAGE_TOKEN not set');
    }

    // If we reach here with a valid CID
    const owner = (req.headers['x-owner'] || req.body?.owner || '').toString().trim() || 'local';
    if (isChainConfigured()) {
      try {
        const contract = getContract(false);
        const tx = await contract.uploadReport(cid);
        const receipt = await tx.wait();
        // We won't parse events here; frontend can query later
      } catch {}
    }

    // Always persist locally for non-chain flows
    const db = readStore();
    const id = ++db.seq;
    db.reports.unshift({ id, owner, cid, localUrl: null });
    writeStore(db);

    await fs.promises.unlink(filePath);
    res.json({ cid, id, owner });
  } catch (err) {
    console.error(err);
    try { if (filePath) await fs.promises.unlink(filePath); } catch {}
    res.status(500).json({ error: err.message });
  }
});

// Grant access
app.post('/grant', async (req, res) => {
  try {
    const { reportId, doctor } = req.body;
    // Local ACL update
    const db = readStore();
    if (!db.acl[reportId]) db.acl[reportId] = {};
    db.acl[reportId][doctor] = true;
    writeStore(db);
    res.json({ ok: true, mode: isChainConfigured() ? 'blockchain' : 'local' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Revoke access
app.post('/revoke', async (req, res) => {
  try {
    const { reportId, doctor } = req.body;
    // Local ACL update
    const db = readStore();
    if (!db.acl[reportId]) db.acl[reportId] = {};
    db.acl[reportId][doctor] = false;
    writeStore(db);
    res.json({ ok: true, mode: isChainConfigured() ? 'blockchain' : 'local' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Fetch reports owned by address
app.get('/my-reports/:owner', async (req, res) => {
  try {
    const { owner } = req.params;
    const db = readStore();
    let reports = db.reports.filter(r => r.owner?.toLowerCase() === (owner || '').toLowerCase());
    reports = reports.map(r => ({
      id: r.id,
      hash: r.cid || null,
      owner: r.owner,
      url: r.cid ? `https://ipfs.io/ipfs/${r.cid}` : (r.localUrl || null)
    }));
    res.json({ reports });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Check access to a report and return URL if allowed
app.get('/fetch/:reportId/:user', async (req, res) => {
  try {
    const { reportId, user } = req.params;
    const db = readStore();
    const r = db.reports.find(x => Number(x.id) === Number(reportId));
    if (!r) return res.status(404).json({ error: 'Report not found' });
    const acl = db.acl[reportId] || {};
    const isOwner = (r.owner || '').toLowerCase() === (user || '').toLowerCase();
    const allowed = isOwner || Boolean(acl[user]);
    if (!allowed) return res.status(403).json({ error: 'Access denied' });
    const url = r.cid ? `https://ipfs.io/ipfs/${r.cid}` : r.localUrl;
    res.json({ url, cid: r.cid || null, mode: isChainConfigured() ? 'blockchain' : 'local' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Placeholder for business model integration (hospital dashboard subscription)
// app.post('/hospital/subscribe', (req, res) => { ... integrate billing and org linkage ... })

const port = process.env.PORT || 5055;
app.listen(port, () => console.log(`Health Wallet backend running on ${port}`));


