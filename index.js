const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const pino = require('pino');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// File upload setup
const upload = multer({ dest: 'uploads/' });

app.use(express.json());
app.use(express.static('public'));

// Global Variables
let sock = null;
let isSpamming = false;
let botName = "KRIX";
let prefix = "!";
let spamDelay = 5;
let targetGroup = "";
let messagesList = [];
let spamInterval = null;
let pairCode = "";

// ================= BAILEYS CONNECTION =================
async function connectToWhatsApp(phoneNumber) {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info');
    const { version } = await fetchLatestBaileysVersion();

    sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        auth: state,
        browser: Browsers.ubuntu("Chrome"),
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr && !sock.authState.creds.registered && phoneNumber) {
            try {
                pairCode = await sock.requestPairingCode(phoneNumber);
                console.log(`Pair Code: ${pairCode}`);
                io.emit('pair_code', { code: pairCode });
            } catch (err) {
                console.log("Pairing Error:", err);
            }
        }

        if (connection === 'open') {
            console.log('✅ Bot Connected!');
            io.emit('status', { connected: true, message: 'Bot Connected!' });
        }

        if (connection === 'close') {
            if (lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut) {
                setTimeout(() => connectToWhatsApp(phoneNumber), 5000);
            }
        }
    });

    // ================= MESSAGE HANDLER =================
    sock.ev.on('messages.upsert', async (chatUpdate) => {
        try {
            const msg = chatUpdate.messages[0];
            if (!msg.message) return;

            const from = msg.key.remoteJid;
            const isGroup = from.endsWith('@g.us');
            let text = "";
            
            if (msg.message.conversation) text = msg.message.conversation;
            else if (msg.message.extendedTextMessage) text = msg.message.extendedTextMessage.text;
            else if (msg.message.ephemeralMessage) {
                const eMsg = msg.message.ephemeralMessage.message;
                if (eMsg.conversation) text = eMsg.conversation;
                else if (eMsg.extendedTextMessage) text = eMsg.extendedTextMessage.text;
            }

            if (!text) return;
            const commandText = text.trim().toLowerCase();

            // 🔥 STOP COMMAND 🔥
            if (commandText === `${prefix}krix`) {
                isSpamming = false;
                if (spamInterval) clearInterval(spamInterval);
                await sock.sendMessage(from, { text: '🛑 Spam rok diya gaya!' });
                return;
            }

            // 🔥 SPAM ALL 🔥
            if (isGroup && commandText === `${prefix}spamall`) {
                if (messagesList.length === 0) {
                    return await sock.sendMessage(from, { text: '❌ Pehle messages upload karo!' });
                }
                
                let targets = [];
                try {
                    const groupMetadata = await sock.groupMetadata(from);
                    targets = groupMetadata.participants.map(p => p.id);
                } catch (err) { return; }

                if (targets.length === 0) return;

                isSpamming = true;
                await sock.sendMessage(from, { text: `😈 Spamming ${targets.length} members!` });

                spamInterval = setInterval(async () => {
                    if (!isSpamming) return clearInterval(spamInterval);
                    const randomMsg = messagesList[Math.floor(Math.random() * messagesList.length)];
                    
                    for (let i = 0; i < targets.length; i += 5) {
                        if (!isSpamming) break;
                        const batch = targets.slice(i, i + 5);
                        const mentionsText = batch.map(t => '@' + t.split('@')[0]).join(' ');
                        try { 
                            await sock.sendMessage(from, { text: `${randomMsg}\n\n${mentionsText}`, mentions: batch }); 
                        } catch (e) {}
                        await new Promise(r => setTimeout(r, 3000));
                    }
                }, spamDelay * 1000);
                return;
            }
        } catch (error) {
            console.log('Handler Error:', error);
        }
    });
}

// ================= API ROUTES =================

// Start Pairing
app.post('/api/pair', (req, res) => {
    const { phone } = req.body;
    if (!phone) return res.status(400).json({ error: 'Phone number chahiye' });
    connectToWhatsApp(phone);
    res.json({ message: 'Pairing started, wait for code...' });
});

// Upload Messages File
app.post('/api/upload', upload.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'File nahi mili' });
    const fileContent = fs.readFileSync(req.file.path, 'utf-8');
    messagesList = fileContent.split('\n').filter(line => line.trim() !== '');
    fs.unlinkSync(req.file.path); // Delete temp file
    res.json({ count: messagesList.length, messages: messagesList.slice(0, 5) });
});

// Start Spam (API se)
app.post('/api/start', (req, res) => {
    const { groupId, delay, prefix: newPrefix, botName: newName } = req.body;
    
    if (!sock) return res.status(400).json({ error: 'Pehle WhatsApp connect karo!' });
    if (messagesList.length === 0) return res.status(400).json({ error: 'Messages list khali hai!' });

    targetGroup = groupId;
    spamDelay = delay;
    prefix = newPrefix || "!";
    botName = newName || "KRIX";

    isSpamming = true;
    
    spamInterval = setInterval(async () => {
        if (!isSpamming) return clearInterval(spamInterval);
        const randomMsg = messagesList[Math.floor(Math.random() * messagesList.length)];
        
        try { 
            await sock.sendMessage(targetGroup, { text: `*${botName}*: ${randomMsg}` }); 
            io.emit('log', `✅ Sent: ${randomMsg.substring(0, 20)}...`);
        } catch (e) {
            io.emit('log', `❌ Error: ${e.message}`);
        }
    }, spamDelay * 1000);

    res.json({ message: 'Spam started successfully!' });
});

// Stop Spam
app.post('/api/stop', (req, res) => {
    isSpamming = false;
    if (spamInterval) clearInterval(spamInterval);
    res.json({ message: 'Spam stopped!' });
});

// Socket Connection
io.on('connection', (socket) => {
    console.log('Client connected');
    if (pairCode) socket.emit('pair_code', { code: pairCode });
});

// Server Start (Render ke liye PORT)
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
});
