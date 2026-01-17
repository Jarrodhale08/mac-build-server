/**
 * Mac iOS Build Server
 *
 * Express API server for building iOS apps locally on a Mac.
 * Implements the API expected by iOSBuildClient.ts.
 */

import express from 'express';
import cors from 'cors';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

import JobManager from './job-manager.js';
import BuildWorker from './build-worker.js';

// Load environment variables
dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load configuration
let config = {
  server: {
    port: parseInt(process.env.IOS_BUILD_SERVER_PORT || '3001', 10),
    host: process.env.IOS_BUILD_SERVER_HOST || '0.0.0.0'
  },
  builds: {
    workDir: process.env.BUILD_WORK_DIR || '/tmp/ios-builds',
    maxConcurrent: 1,
    timeout: 1800000 // 30 minutes
  },
  signing: {
    teamId: process.env.APPLE_TEAM_ID,
    signingIdentity: process.env.SIGNING_IDENTITY || 'Apple Distribution',
    provisioningProfile: process.env.PROVISIONING_PROFILE_NAME
  },
  github: {
    token: process.env.GITHUB_TOKEN
  },
  auth: {
    token: process.env.IOS_BUILD_SERVER_TOKEN
  }
};

// Try to load config file
const configPath = path.join(__dirname, 'config', 'default.json');
if (fs.existsSync(configPath)) {
  const fileConfig = fs.readJsonSync(configPath);
  config = { ...config, ...fileConfig };
}

// Initialize services
const jobManager = new JobManager({
  workDir: config.builds.workDir,
  logsDir: path.join(__dirname, 'logs'),
  maxConcurrent: config.builds.maxConcurrent
});

const buildWorker = new BuildWorker(jobManager, {
  workDir: config.builds.workDir,
  timeout: config.builds.timeout,
  teamId: config.signing.teamId,
  signingIdentity: config.signing.signingIdentity,
  provisioningProfile: config.signing.provisioningProfile,
  githubToken: config.github.token
});

// Create Express app
const app = express();

// Middleware
app.use(cors());
app.use(express.json({ limit: '500mb' })); // Large limit for zip uploads

// Authentication middleware
const authenticate = (req, res, next) => {
  if (config.auth.token) {
    const providedToken = req.headers['x-api-token'];
    if (providedToken !== config.auth.token) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
  }
  next();
};

// Apply auth to all routes except health
app.use((req, res, next) => {
  if (req.path === '/health') {
    return next();
  }
  authenticate(req, res, next);
});

// ============================================================================
// Health Check
// ============================================================================

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
    xcode: checkXcodeInstalled(),
    node: process.version
  });
});

// Also support POST for health (client uses POST)
app.post('/health', (req, res) => {
  res.json({
    status: 'ok',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
    xcode: checkXcodeInstalled(),
    node: process.version
  });
});

// ============================================================================
// Project Sync
// ============================================================================

/**
 * POST /sync
 * Sync a project from zip data
 */
app.post('/sync', async (req, res) => {
  try {
    const { projectName, zipData, repoUrl, branch } = req.body;

    if (!projectName) {
      return res.status(400).json({ error: 'projectName is required' });
    }

    // Create a job for syncing
    const job = jobManager.createJob(projectName, { buildType: 'release' });

    if (zipData) {
      // Sync from zip data
      await buildWorker.extractZipData(job.workDir, zipData);
      jobManager.updateStatus(job.id, 'success');

      // Count synced files
      const syncedFiles = countFiles(job.workDir);

      res.json({
        success: true,
        jobId: job.id,
        projectName,
        syncedFiles,
        workDir: job.workDir
      });

    } else if (repoUrl) {
      // Sync from GitHub
      await buildWorker.syncFromGitHub(job.id, repoUrl, job.workDir, branch || 'main');

      const syncedFiles = countFiles(job.workDir);

      res.json({
        success: true,
        jobId: job.id,
        projectName,
        syncedFiles,
        workDir: job.workDir
      });

    } else {
      return res.status(400).json({ error: 'Either zipData or repoUrl is required' });
    }

  } catch (error) {
    console.error('Sync error:', error);
    res.status(500).json({
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

/**
 * POST /sync/file
 * Sync a single file (incremental update)
 */
app.post('/sync/file', async (req, res) => {
  try {
    const { projectName, filePath, content } = req.body;

    if (!projectName || !filePath || content === undefined) {
      return res.status(400).json({ error: 'projectName, filePath, and content are required' });
    }

    // Find existing job work directory for this project
    const jobs = jobManager.getAllJobs();
    const projectJob = jobs.find(j => j.projectName === projectName);

    if (!projectJob) {
      return res.status(404).json({ error: 'Project not found. Run /sync first.' });
    }

    const fullPath = path.join(projectJob.workDir, filePath);
    fs.ensureDirSync(path.dirname(fullPath));
    fs.writeFileSync(fullPath, content);

    res.json({ success: true });

  } catch (error) {
    console.error('File sync error:', error);
    res.status(500).json({
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

// ============================================================================
// Build Management
// ============================================================================

/**
 * POST /build
 * Start a build for an already-synced project
 */
app.post('/build', async (req, res) => {
  try {
    const {
      projectName,
      jobId,
      buildType = 'release',
      simulator,
      runTests = false,
      launchOnComplete = false,
      uploadToAppStore = false
    } = req.body;

    let job;

    if (jobId) {
      // Use existing job
      job = jobManager.getJob(jobId);
      if (!job) {
        return res.status(404).json({ error: 'Job not found' });
      }
    } else if (projectName) {
      // Find job by project name
      const jobs = jobManager.getAllJobs();
      job = jobs.find(j => j.projectName === projectName && j.status !== 'failed');

      if (!job) {
        return res.status(404).json({ error: 'Project not found. Run /sync first.' });
      }
    } else {
      return res.status(400).json({ error: 'projectName or jobId is required' });
    }

    // Update job options
    job.buildType = buildType;
    job.simulator = simulator;
    job.runTests = runTests;
    job.launchOnComplete = launchOnComplete;
    job.uploadToAppStore = uploadToAppStore;

    // Start build asynchronously
    setImmediate(() => buildWorker.startBuild(job));

    const wsUrl = `ws://${config.server.host}:${config.server.port}/logs/${job.id}`;

    res.json({
      jobId: job.id,
      status: 'queued',
      wsUrl
    });

  } catch (error) {
    console.error('Build start error:', error);
    res.status(500).json({
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

/**
 * POST /build/quick
 * Sync and build in one request
 */
app.post('/build/quick', async (req, res) => {
  try {
    const {
      projectName,
      zipData,
      repoUrl,
      branch = 'main',
      buildType = 'release',
      simulator,
      runTests = false,
      launchOnComplete = false,
      uploadToAppStore = false
    } = req.body;

    if (!projectName) {
      return res.status(400).json({ error: 'projectName is required' });
    }

    if (!zipData && !repoUrl) {
      return res.status(400).json({ error: 'Either zipData or repoUrl is required' });
    }

    // Create job
    const job = jobManager.createJob(projectName, {
      buildType,
      simulator,
      runTests,
      launchOnComplete,
      uploadToAppStore
    });

    // Start sync + build asynchronously
    setImmediate(async () => {
      try {
        if (zipData) {
          await buildWorker.extractZipData(job.workDir, zipData);
        } else {
          await buildWorker.syncFromGitHub(job.id, repoUrl, job.workDir, branch);
        }
        await buildWorker.startBuild(job);
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        jobManager.updateStatus(job.id, 'failed', errorMsg);
      }
    });

    const wsUrl = `ws://${config.server.host}:${config.server.port}/logs/${job.id}`;

    res.json({
      jobId: job.id,
      status: 'queued',
      wsUrl
    });

  } catch (error) {
    console.error('Quick build error:', error);
    res.status(500).json({
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

/**
 * POST /build/:jobId/cancel
 * Cancel a build
 */
app.post('/build/:jobId/cancel', (req, res) => {
  const { jobId } = req.params;

  const job = jobManager.getJob(jobId);
  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }

  const cancelled = jobManager.cancelJob(jobId);
  buildWorker.cancelCurrentBuild();

  res.json({
    success: cancelled,
    jobId,
    status: job.status
  });
});

// ============================================================================
// Status and Logs
// ============================================================================

/**
 * GET /status/:jobId
 * Get build status
 */
app.get('/status/:jobId', (req, res) => {
  const { jobId } = req.params;

  const job = jobManager.getJob(jobId);
  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }

  res.json({
    job: {
      id: job.id,
      projectName: job.projectName,
      status: job.status,
      buildType: job.buildType,
      error: job.error,
      duration: job.duration,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      artifacts: job.artifacts
    }
  });
});

/**
 * GET /status/:jobId/logs
 * Get build logs
 */
app.get('/status/:jobId/logs', (req, res) => {
  const { jobId } = req.params;

  const job = jobManager.getJob(jobId);
  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }

  res.json({
    logs: job.logs
  });
});

// ============================================================================
// Artifacts
// ============================================================================

/**
 * GET /artifacts/:jobId
 * Download build artifacts (IPA file)
 */
app.get('/artifacts/:jobId', (req, res) => {
  const { jobId } = req.params;

  const job = jobManager.getJob(jobId);
  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }

  if (job.status !== 'success') {
    return res.status(400).json({ error: 'Build not complete' });
  }

  if (!job.artifacts?.ipaPath || !fs.existsSync(job.artifacts.ipaPath)) {
    return res.status(404).json({ error: 'IPA file not found' });
  }

  res.download(job.artifacts.ipaPath);
});

// ============================================================================
// Jobs List
// ============================================================================

/**
 * GET /jobs
 * List all jobs
 */
app.get('/jobs', (req, res) => {
  const jobs = jobManager.getAllJobs();

  res.json({
    jobs: jobs.map(j => ({
      id: j.id,
      projectName: j.projectName,
      status: j.status,
      buildType: j.buildType,
      createdAt: j.createdAt,
      duration: j.duration
    }))
  });
});

// ============================================================================
// Utility Functions
// ============================================================================

function checkXcodeInstalled() {
  try {
    const { execSync } = require('child_process');
    const result = execSync('xcodebuild -version', { encoding: 'utf8' });
    const match = result.match(/Xcode (\d+\.\d+)/);
    return match ? match[1] : 'unknown';
  } catch {
    return 'not installed';
  }
}

function countFiles(dir) {
  let count = 0;
  const items = fs.readdirSync(dir);
  for (const item of items) {
    const fullPath = path.join(dir, item);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      count += countFiles(fullPath);
    } else {
      count++;
    }
  }
  return count;
}

// ============================================================================
// Start Server
// ============================================================================

const PORT = config.server.port;
const HOST = config.server.host;

app.listen(PORT, HOST, () => {
  console.log('');
  console.log('╔═══════════════════════════════════════════════════════════════════╗');
  console.log('║              Mac iOS Build Server                                  ║');
  console.log('╠═══════════════════════════════════════════════════════════════════╣');
  console.log(`║  Server running at: http://${HOST}:${PORT}                         `);
  console.log('║                                                                    ║');
  console.log('║  Endpoints:                                                        ║');
  console.log('║    GET  /health           - Server health check                   ║');
  console.log('║    POST /sync             - Sync project from zip/GitHub          ║');
  console.log('║    POST /sync/file        - Sync single file                      ║');
  console.log('║    POST /build            - Start build                           ║');
  console.log('║    POST /build/quick      - Sync + build                          ║');
  console.log('║    GET  /status/:jobId    - Get build status                      ║');
  console.log('║    GET  /status/:jobId/logs - Get build logs                      ║');
  console.log('║    POST /build/:jobId/cancel - Cancel build                       ║');
  console.log('║    GET  /artifacts/:jobId - Download IPA                          ║');
  console.log('║    GET  /jobs             - List all jobs                         ║');
  console.log('║                                                                    ║');
  console.log('╚═══════════════════════════════════════════════════════════════════╝');
  console.log('');

  // Log configuration status
  console.log('Configuration:');
  console.log(`  Work Directory: ${config.builds.workDir}`);
  console.log(`  Team ID: ${config.signing.teamId || '(not set)'}`);
  console.log(`  Signing Identity: ${config.signing.signingIdentity}`);
  console.log(`  Provisioning Profile: ${config.signing.provisioningProfile || '(not set)'}`);
  console.log(`  GitHub Token: ${config.github.token ? '(set)' : '(not set)'}`);
  console.log(`  Auth Token: ${config.auth.token ? '(set)' : '(not required)'}`);
  console.log('');
});

// Cleanup old jobs every hour
setInterval(() => {
  jobManager.cleanupOldJobs(24 * 60 * 60 * 1000); // 24 hours
}, 60 * 60 * 1000);

export default app;
