
const path = require("path");
const fs = require("fs");

const SAVED_DIR = path.join(__dirname, "saved");

if (!fs.existsSync(SAVED_DIR)) {
	fs.mkdirSync(SAVED_DIR);
}

// Bloodmoon fixes (2026-12-17):
// - nothing is read or written before the account is known (no "undefined-undefined.json"; setlock says to log in first);
// - files are written to a .tmp file and then renamed, so a crash or a killed Toolbox can't leave a broken file;
// - a broken file is kept as .corrupted instead of being overwritten;
// - a saved copy is checked (hex, length) before it is sent to the game; a bad one lets the server's settings through.
// Later the same day: a saved copy is no longer kept in memory and written again at the next save or exit, so a copy
// made by Settings Saver's "settings <name>" is not overwritten with the old settings.
module.exports = function saver(mod) {
	const dataToSave = {};

	mod.hook("S_LOAD_CLIENT_ACCOUNT_SETTING", "raw", sLoadClientSetting.bind(null, "accountSettings"));
	mod.hook("S_REPLY_CLIENT_CHAT_OPTION_SETTING", "raw", sLoadClientSetting.bind(null, "chatSettings"));
	mod.hook("C_SAVE_CLIENT_ACCOUNT_SETTING", "raw", cSaveClientSetting.bind(null, "accountSettings"));
	mod.hook("C_SAVE_CLIENT_CHAT_OPTION_SETTING", "raw", cSaveClientSetting.bind(null, "chatSettings"));
	mod.hook("S_EXIT", "raw", { "filter": { "fake": null } }, () => { sExit(); });
	mod.hook("S_DECO_UI_INFO", "raw", () => { sExit(); });

	mod.command.add("setlock", () => {
		if (!accountKnown()) {
			mod.command.message("Log in a character first.");
			return;
		}

		const jsonData = getData();
		jsonData.lock = !jsonData.lock;
		saveData(jsonData);
		mod.command.message(`Your settings are ${jsonData.lock ? "locked" : "unlocked"}.`);
	});

	function sLoadClientSetting(key, opcode, payload) {
		if (!accountKnown()) return;

		const jsonData = getData();
		const stored = storedPacket(jsonData[key], getPacketInfo(payload).opcode);

		if (stored && !stored.equals(payload)) {
			mod.toClient(stored);
			return false;
		}
	}

	function cSaveClientSetting(key, opcode, payload) {
		dataToSave[key] = getPacketInfo(payload);
		// save now: after a crash, a killed game or a lost connection there is no S_EXIT
		sExit();
	}

	function sExit() {
		if (!accountKnown() || Object.keys(dataToSave).length === 0) return;

		const jsonData = getData();

		saveData(jsonData.lock ?
			{ ...dataToSave, ...jsonData, "lock": jsonData.lock } :
			{ ...jsonData, ...dataToSave, "lock": jsonData.lock }
		);

		// saved: an old copy kept here must not be written again later (over a copy made by Settings Saver)
		for (const key of Object.keys(dataToSave)) delete dataToSave[key];
	}

	function accountKnown() {
		return mod.game.accountId != null && mod.game.serverId != null;
	}

	function fileName() {
		return path.join(SAVED_DIR, `${mod.game.serverId}-${mod.game.accountId}.json`);
	}

	function getData() {
		const file = fileName();
		let text;

		try {
			text = fs.readFileSync(file, "utf8");
		} catch (_) {
			return {};
		}

		try {
			const data = JSON.parse(text);
			if (data && typeof data === "object" && !Array.isArray(data)) return data;
		} catch (_) {
			// fall through
		}

		// keep the broken file for a look instead of overwriting it with the next save
		try {
			fs.renameSync(file, `${file}.corrupted`);
		} catch (_) {
			// ignore
		}

		return {};
	}

	function saveData(data) {
		const file = fileName();
		const tmp = `${file}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(data, null, 4));
		fs.renameSync(tmp, file);
	}

	// the saved copy as a packet with the current opcode, or null when it is missing or not a valid packet
	function storedPacket(entry, opcodeHex) {
		if (!entry || typeof entry.length !== "string" || typeof entry.payload !== "string") return null;
		if (!/^[0-9a-f]{4}$/i.test(entry.length) || !/^([0-9a-f]{2})*$/i.test(entry.payload)) return null;

		const packet = Buffer.from(`${entry.length}${opcodeHex}${entry.payload}`, "hex");
		return packet.readUInt16LE(0) === packet.length ? packet : null;
	}

	function getPacketInfo(payload) {
		const data = payload.toString("hex");
		return {
			"length": data.slice(0, 4),
			"opcode": data.slice(4, 8),
			"payload": data.slice(8)
		};
	}
};
