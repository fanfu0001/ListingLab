import {loadEnvFile} from '../server/env.mjs';
import {deploymentReadiness} from '../server/readiness.mjs';
await loadEnvFile('.env');
const result=deploymentReadiness();
console.log(JSON.stringify(result,null,2));
process.exitCode=result.ready?0:1;
