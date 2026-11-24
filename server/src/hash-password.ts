import readline from 'node:readline';
import bcrypt from 'bcryptjs';

const BCRYPT_ROUNDS = 12;

async function readPasswordFromStdin(): Promise<string> {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }

  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: true,
    });

    // Mask typed characters on interactive TTY
    const originalWrite = (rl as unknown as { _writeToOutput?: (s: string) => void })._writeToOutput;
    let prompting = true;
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (str: string) => {
      if (prompting) {
        process.stderr.write(str);
      }
    };

    rl.question('Ange lösenord: ', (answer) => {
      prompting = true;
      process.stderr.write('\n');
      if (originalWrite) {
        (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = originalWrite;
      }
      rl.close();
      resolve(answer);
    });
    prompting = false;

    rl.on('error', reject);
  });
}

async function main() {
  const password = await readPasswordFromStdin();
  if (!password) {
    console.error('Fel: Lösenordet får inte vara tomt.');
    process.exit(1);
  }

  const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  console.log(hash);
  if (process.stderr.isTTY) {
    console.error(
      '\nTips: Om du klistrar in hashen i compose.yaml, ersätt varje "$" med "$$" (Docker Compose-escapning).',
    );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
