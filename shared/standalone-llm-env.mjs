// Standalone entry points use the same LLM as the workflow.
// Never attach the shared credential to a different endpoint.
import './project-env.mjs';

const env = process.env;
for (const prefix of ['OUTLINE','SCRIPT','ACTION','STORYBOARD','ART_ASSET_TEXT','KEYFRAME_TEXT']) {
  const url = prefix + '_API_URL';
  const key = prefix + '_API_KEY';
  const model = prefix + '_MODEL';
  if (env.WORKFLOW_API_URL && !env[url]) env[url] = env.WORKFLOW_API_URL;
  if (env.WORKFLOW_API_KEY && !env[key] && env[url] === env.WORKFLOW_API_URL && env[url])
    env[key] = env.WORKFLOW_API_KEY;
  if (env.WORKFLOW_MODEL && !env[model]) env[model] = env.WORKFLOW_MODEL;
}

if (process.argv[2] === '--check' && !(env.WORKFLOW_API_KEY && env.WORKFLOW_MODEL && env.WORKFLOW_API_URL))
  process.exitCode = 1;
