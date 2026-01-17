/**
 * Job Manager
 *
 * Manages build job queue, status tracking, and log storage.
 */

import { v4 as uuidv4 } from 'uuid';
import fs from 'fs-extra';
import path from 'path';

/**
 * @typedef {'queued' | 'syncing' | 'installing' | 'prebuilding' | 'podinstall' | 'archiving' | 'exporting' | 'uploading' | 'success' | 'failed' | 'cancelled'} JobStatus
 */

/**
 * @typedef {Object} LogEntry
 * @property {string} timestamp
 * @property {'info' | 'warn' | 'error' | 'success'} level
 * @property {string} message
 * @property {string} [phase]
 */

/**
 * @typedef {Object} Job
 * @property {string} id
 * @property {string} projectName
 * @property {JobStatus} status
 * @property {string} buildType
 * @property {boolean} uploadToAppStore
 * @property {boolean} runTests
 * @property {boolean} launchOnComplete
 * @property {string} [simulator]
 * @property {string} workDir
 * @property {LogEntry[]} logs
 * @property {string} [error]
 * @property {Date} createdAt
 * @property {Date} [startedAt]
 * @property {Date} [completedAt]
 * @property {string} [duration]
 * @property {Object} [artifacts]
 * @property {string} [artifacts.ipaPath]
 * @property {string} [artifacts.archivePath]
 */

class JobManager {
  constructor(config = {}) {
    /** @type {Map<string, Job>} */
    this.jobs = new Map();

    /** @type {Job[]} */
    this.queue = [];

    /** @type {Job|null} */
    this.currentJob = null;

    this.workDir = config.workDir || '/tmp/ios-builds';
    this.logsDir = config.logsDir || path.join(process.cwd(), 'logs');
    this.maxConcurrent = config.maxConcurrent || 1;

    // Ensure directories exist
    fs.ensureDirSync(this.workDir);
    fs.ensureDirSync(this.logsDir);
  }

  /**
   * Create a new build job
   * @param {string} projectName
   * @param {Object} options
   * @returns {Job}
   */
  createJob(projectName, options = {}) {
    const id = uuidv4();
    const workDir = path.join(this.workDir, id);

    /** @type {Job} */
    const job = {
      id,
      projectName,
      status: 'queued',
      buildType: options.buildType || 'release',
      uploadToAppStore: options.uploadToAppStore || false,
      runTests: options.runTests || false,
      launchOnComplete: options.launchOnComplete || false,
      simulator: options.simulator,
      workDir,
      logs: [],
      createdAt: new Date(),
      artifacts: {}
    };

    this.jobs.set(id, job);
    this.queue.push(job);

    this.addLog(id, 'info', `Job created for project: ${projectName}`, 'init');

    return job;
  }

  /**
   * Get a job by ID
   * @param {string} jobId
   * @returns {Job|undefined}
   */
  getJob(jobId) {
    return this.jobs.get(jobId);
  }

  /**
   * Get next job from queue
   * @returns {Job|null}
   */
  getNextJob() {
    if (this.currentJob) {
      return null; // Already processing
    }

    const job = this.queue.shift();
    if (job) {
      this.currentJob = job;
    }
    return job || null;
  }

  /**
   * Update job status
   * @param {string} jobId
   * @param {JobStatus} status
   * @param {string} [error]
   */
  updateStatus(jobId, status, error = undefined) {
    const job = this.jobs.get(jobId);
    if (!job) return;

    job.status = status;

    if (status === 'syncing' && !job.startedAt) {
      job.startedAt = new Date();
    }

    if (['success', 'failed', 'cancelled'].includes(status)) {
      job.completedAt = new Date();
      if (job.startedAt) {
        const durationMs = job.completedAt.getTime() - job.startedAt.getTime();
        job.duration = this.formatDuration(durationMs);
      }

      // Clear current job reference
      if (this.currentJob?.id === jobId) {
        this.currentJob = null;
      }
    }

    if (error) {
      job.error = error;
    }

    // Log status change
    const level = status === 'failed' ? 'error' : (status === 'success' ? 'success' : 'info');
    this.addLog(jobId, level, `Status changed to: ${status}${error ? ` - ${error}` : ''}`, 'status');

    // Persist logs to file
    this.persistLogs(jobId);
  }

  /**
   * Add a log entry to a job
   * @param {string} jobId
   * @param {'info' | 'warn' | 'error' | 'success'} level
   * @param {string} message
   * @param {string} [phase]
   */
  addLog(jobId, level, message, phase = undefined) {
    const job = this.jobs.get(jobId);
    if (!job) return;

    const entry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      phase
    };

    job.logs.push(entry);

    // Also log to console
    const prefix = `[${jobId.substring(0, 8)}]`;
    const levelColor = {
      info: '\x1b[36m',
      warn: '\x1b[33m',
      error: '\x1b[31m',
      success: '\x1b[32m'
    };
    const reset = '\x1b[0m';
    console.log(`${levelColor[level]}${prefix} [${level.toUpperCase()}]${reset} ${message}`);
  }

  /**
   * Get logs for a job
   * @param {string} jobId
   * @returns {LogEntry[]}
   */
  getLogs(jobId) {
    const job = this.jobs.get(jobId);
    return job?.logs || [];
  }

  /**
   * Set artifacts for a job
   * @param {string} jobId
   * @param {Object} artifacts
   */
  setArtifacts(jobId, artifacts) {
    const job = this.jobs.get(jobId);
    if (job) {
      job.artifacts = { ...job.artifacts, ...artifacts };
    }
  }

  /**
   * Cancel a job
   * @param {string} jobId
   * @returns {boolean}
   */
  cancelJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return false;

    // Remove from queue if queued
    const queueIndex = this.queue.findIndex(j => j.id === jobId);
    if (queueIndex !== -1) {
      this.queue.splice(queueIndex, 1);
    }

    // Update status
    this.updateStatus(jobId, 'cancelled', 'Cancelled by user');

    return true;
  }

  /**
   * Format duration in human-readable format
   * @param {number} ms
   * @returns {string}
   */
  formatDuration(ms) {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);

    if (hours > 0) {
      return `${hours}h ${minutes % 60}m ${seconds % 60}s`;
    } else if (minutes > 0) {
      return `${minutes}m ${seconds % 60}s`;
    } else {
      return `${seconds}s`;
    }
  }

  /**
   * Persist logs to file
   * @param {string} jobId
   */
  persistLogs(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return;

    const logFile = path.join(this.logsDir, `${jobId}.json`);
    fs.writeJsonSync(logFile, {
      id: job.id,
      projectName: job.projectName,
      status: job.status,
      buildType: job.buildType,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      duration: job.duration,
      error: job.error,
      artifacts: job.artifacts,
      logs: job.logs
    }, { spaces: 2 });
  }

  /**
   * Get all jobs (for status overview)
   * @returns {Job[]}
   */
  getAllJobs() {
    return Array.from(this.jobs.values());
  }

  /**
   * Clean up old jobs
   * @param {number} maxAgeMs - Maximum age in milliseconds
   */
  cleanupOldJobs(maxAgeMs = 24 * 60 * 60 * 1000) {
    const now = Date.now();

    for (const [id, job] of this.jobs.entries()) {
      if (job.completedAt && (now - job.completedAt.getTime() > maxAgeMs)) {
        // Remove work directory
        if (fs.existsSync(job.workDir)) {
          fs.removeSync(job.workDir);
        }
        this.jobs.delete(id);
        this.addLog(id, 'info', `Job cleaned up after ${this.formatDuration(maxAgeMs)}`, 'cleanup');
      }
    }
  }
}

export default JobManager;
