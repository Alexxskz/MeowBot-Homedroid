import { watchFile, unwatchFile } from "fs";
import chalk from "chalk";
import { fileURLToPath } from "url";

global.owner = (process.env.OWNER_NUMBERS || '')
  .split(',')
  .map((number) => number.trim())
  .filter(Boolean);

global.dev = "© Powered by Zev";

global.links = {
  api: "",
  channel: "",
  github: "",
  gmail: process.env.CONTACT_EMAIL || ""
};

global.my = {
  ch1: ""
};

global.APIs = {
  vreden: {
    url: "https://api.vreden.web.id",
    key: null
  },
  ootaizumi: {
    url: "https://api.ootaizumi.web.id",
    key: null
  },
  delirius: {
    url: "https://api.delirius.store",
    key: null
  },
  zenzxz: {
    url: "https://api.zenzxz.my.id",
    key: null
  },
  siputzx: {
    url: "https://app.siputzx.my.id",
    key: null
  },
  yuki: {
    url: "https://api.yuki-wabot.my.id",
    key: process.env.YUKI_API_KEY || null
  }
};

global.mess = {
  socket: "《✧》 Este comando solo puede ser ejecutado por un Socket.",
  admin: "✿ 𝚂o𝗅o 𝖺𝖽𝗆𝗂𝗇𝗌 𝗉𝗎𝖾𝖽𝖾𝗇 𝗎𝗌𝖺𝗋 𝖾𝗌Ɨ𝖾 𝖼o𝗆𝖺𝗇𝖽o.",
  botAdmin: "《✧》 Este comando solo puede ser ejecutado si el Socket es Administrador del Grupo."
};

const file = fileURLToPath(import.meta.url);

watchFile(file, () => {
  unwatchFile(file);
  console.log(chalk.green("✓ settings.js actualizado."));
});

global.api = {
  url: 'https://api.alyacore.xyz',
  key: process.env.ALYACORE_API_KEY || ''
}

global.msgglobal = '✿ Ocurrió un problema, intenta de nuevo en un momento.'
