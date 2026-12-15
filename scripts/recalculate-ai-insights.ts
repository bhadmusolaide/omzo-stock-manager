import dotenv from 'dotenv';

// Match Next.js precedence: .env.local overrides .env.
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

import { recalculateAllInsights } from '../src/lib/ai/aiService';

async function main() {
  const result = await recalculateAllInsights();
  console.log(result.message);
  if (!result.success) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('AI insight recalculation failed:', error);
  process.exitCode = 1;
});
