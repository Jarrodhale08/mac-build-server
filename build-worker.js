/**
 * Build Worker
 *
 * Executes iOS builds: npm install, expo prebuild, pod install, xcodebuild
 */

import { spawn } from 'child_process';
import fs from 'fs-extra';
import path from 'path';
import simpleGit from 'simple-git';
import AdmZip from 'adm-zip';

class BuildWorker {
  /**
   * @param {import('./job-manager.js').default} jobManager
   * @param {Object} config
   */
  constructor(jobManager, config = {}) {
    this.jobManager = jobManager;
    this.config = {
      workDir: config.workDir || '/tmp/ios-builds',
      timeout: config.timeout || 1800000, // 30 minutes
      teamId: config.teamId || process.env.APPLE_TEAM_ID,
      signingIdentity: config.signingIdentity || 'Apple Distribution',
      provisioningProfile: config.provisioningProfile || process.env.PROVISIONING_PROFILE_NAME,
      githubToken: config.githubToken || process.env.GITHUB_TOKEN
    };

    this.isProcessing = false;
    this.currentProcess = null;
  }

  /**
   * Extract zip data to work directory
   * @param {string} workDir
   * @param {string} zipData - Base64 encoded zip
   */
  async extractZipData(workDir, zipData) {
    fs.ensureDirSync(workDir);

    const zipBuffer = Buffer.from(zipData, 'base64');
    const zip = new AdmZip(zipBuffer);
    zip.extractAllTo(workDir, true);
  }

  /**
   * Clone or pull a repository
   * @param {string} jobId
   * @param {string} repoUrl
   * @param {string} workDir
   * @param {string} [branch='main']
   */
  async syncFromGitHub(jobId, repoUrl, workDir, branch = 'main') {
    this.jobManager.updateStatus(jobId, 'syncing');
    this.jobManager.addLog(jobId, 'info', `Syncing from GitHub: ${repoUrl}`, 'sync');

    const git = simpleGit();

    // Inject token for private repos
    let authUrl = repoUrl;
    if (this.config.githubToken && repoUrl.startsWith('https://')) {
      authUrl = repoUrl.replace('https://', `https://${this.config.githubToken}@`);
    }

    if (fs.existsSync(path.join(workDir, '.git'))) {
      // Pull existing repo
      this.jobManager.addLog(jobId, 'info', 'Pulling latest changes...', 'sync');
      const repoGit = simpleGit(workDir);
      await repoGit.fetch('origin', branch);
      await repoGit.reset(['--hard', `origin/${branch}`]);
      await repoGit.clean('f', ['-d']);
    } else {
      // Clone fresh
      this.jobManager.addLog(jobId, 'info', 'Cloning repository...', 'sync');
      fs.ensureDirSync(workDir);
      await git.clone(authUrl, workDir, ['--branch', branch, '--depth', '1']);
    }

    this.jobManager.addLog(jobId, 'success', 'GitHub sync complete', 'sync');
  }

  /**
   * Run a shell command and stream output
   * @param {string} jobId
   * @param {string} command
   * @param {string[]} args
   * @param {string} cwd
   * @param {string} phase
   * @returns {Promise<{code: number, stdout: string, stderr: string}>}
   */
  runCommand(jobId, command, args, cwd, phase) {
    return new Promise((resolve, reject) => {
      this.jobManager.addLog(jobId, 'info', `Running: ${command} ${args.join(' ')}`, phase);

      const proc = spawn(command, args, {
        cwd,
        env: {
          ...process.env,
          // Ensure CocoaPods can find the right Ruby
          PATH: `/usr/local/bin:/opt/homebrew/bin:${process.env.PATH}`,
          // Disable interactive prompts
          CI: '1'
        },
        shell: true
      });

      this.currentProcess = proc;

      let stdout = '';
      let stderr = '';

      proc.stdout.on('data', (data) => {
        const text = data.toString();
        stdout += text;
        // Log significant lines
        const lines = text.split('\n').filter(l => l.trim());
        for (const line of lines) {
          if (line.includes('error:') || line.includes('Error:')) {
            this.jobManager.addLog(jobId, 'error', line.trim(), phase);
          } else if (line.includes('warning:') || line.includes('Warning:')) {
            this.jobManager.addLog(jobId, 'warn', line.trim(), phase);
          } else if (line.includes('BUILD SUCCEEDED') || line.includes('ARCHIVE SUCCEEDED')) {
            this.jobManager.addLog(jobId, 'success', line.trim(), phase);
          }
        }
      });

      proc.stderr.on('data', (data) => {
        const text = data.toString();
        stderr += text;
        // Log errors
        const lines = text.split('\n').filter(l => l.trim());
        for (const line of lines) {
          if (line.includes('error:') || line.includes('Error:')) {
            this.jobManager.addLog(jobId, 'error', line.trim(), phase);
          }
        }
      });

      proc.on('close', (code) => {
        this.currentProcess = null;
        resolve({ code: code || 0, stdout, stderr });
      });

      proc.on('error', (err) => {
        this.currentProcess = null;
        reject(err);
      });
    });
  }

  /**
   * Start a build job
   * @param {import('./job-manager.js').Job} job
   */
  async startBuild(job) {
    if (this.isProcessing) {
      this.jobManager.addLog(job.id, 'warn', 'Build already in progress, job queued', 'init');
      return;
    }

    this.isProcessing = true;

    try {
      const workDir = job.workDir;
      const projectPath = workDir;

      // Phase 1: npm install
      await this.runNpmInstall(job.id, projectPath);

      // Phase 2: Expo prebuild
      await this.runExpoPrebuild(job.id, projectPath);

      // Phase 3: Pod install
      await this.runPodInstall(job.id, projectPath);

      // Phase 4: Archive
      const archivePath = await this.runXcodeArchive(job.id, projectPath, job.buildType);

      // Phase 5: Export IPA
      const ipaPath = await this.runXcodeExport(job.id, projectPath, archivePath);

      // Set artifacts
      this.jobManager.setArtifacts(job.id, {
        archivePath,
        ipaPath
      });

      // Phase 6: Upload to App Store (optional)
      if (job.uploadToAppStore) {
        await this.uploadToAppStore(job.id, ipaPath);
      }

      this.jobManager.updateStatus(job.id, 'success');
      this.jobManager.addLog(job.id, 'success', 'Build completed successfully!', 'complete');

    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      this.jobManager.updateStatus(job.id, 'failed', errorMsg);
      this.jobManager.addLog(job.id, 'error', `Build failed: ${errorMsg}`, 'error');

    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * Run npm install
   */
  async runNpmInstall(jobId, projectPath) {
    this.jobManager.updateStatus(jobId, 'installing');
    this.jobManager.addLog(jobId, 'info', 'Installing npm dependencies...', 'npm');

    const result = await this.runCommand(
      jobId,
      'npm',
      ['install', '--legacy-peer-deps'],
      projectPath,
      'npm'
    );

    if (result.code !== 0) {
      throw new Error(`npm install failed with exit code ${result.code}`);
    }

    this.jobManager.addLog(jobId, 'success', 'npm install complete', 'npm');
  }

  /**
   * Run expo prebuild
   */
  async runExpoPrebuild(jobId, projectPath) {
    this.jobManager.updateStatus(jobId, 'prebuilding');
    this.jobManager.addLog(jobId, 'info', 'Running expo prebuild...', 'prebuild');

    const result = await this.runCommand(
      jobId,
      'npx',
      ['expo', 'prebuild', '--platform', 'ios', '--clean'],
      projectPath,
      'prebuild'
    );

    if (result.code !== 0) {
      throw new Error(`expo prebuild failed with exit code ${result.code}`);
    }

    // Verify ios directory was created
    const iosDir = path.join(projectPath, 'ios');
    if (!fs.existsSync(iosDir)) {
      throw new Error('expo prebuild did not create ios directory');
    }

    this.jobManager.addLog(jobId, 'success', 'expo prebuild complete', 'prebuild');
  }

  /**
   * Run pod install
   */
  async runPodInstall(jobId, projectPath) {
    this.jobManager.updateStatus(jobId, 'podinstall');
    this.jobManager.addLog(jobId, 'info', 'Installing CocoaPods dependencies...', 'pods');

    const iosDir = path.join(projectPath, 'ios');

    // Update pod repo first
    await this.runCommand(jobId, 'pod', ['repo', 'update'], iosDir, 'pods');

    const result = await this.runCommand(
      jobId,
      'pod',
      ['install'],
      iosDir,
      'pods'
    );

    if (result.code !== 0) {
      throw new Error(`pod install failed with exit code ${result.code}`);
    }

    this.jobManager.addLog(jobId, 'success', 'pod install complete', 'pods');
  }

  /**
   * Run xcodebuild archive
   */
  async runXcodeArchive(jobId, projectPath, buildType) {
    this.jobManager.updateStatus(jobId, 'archiving');
    this.jobManager.addLog(jobId, 'info', 'Creating Xcode archive...', 'archive');

    const iosDir = path.join(projectPath, 'ios');
    const buildDir = path.join(projectPath, 'build');
    fs.ensureDirSync(buildDir);

    // Find the workspace and scheme
    const { workspace, scheme } = await this.findXcodeProject(iosDir);

    const archivePath = path.join(buildDir, `${scheme}.xcarchive`);
    const configuration = buildType === 'release' ? 'Release' : 'Debug';

    const args = [
      '-workspace', workspace,
      '-scheme', scheme,
      '-configuration', configuration,
      '-archivePath', archivePath,
      '-destination', 'generic/platform=iOS',
      'archive',
      'CODE_SIGN_STYLE=Manual',
      `DEVELOPMENT_TEAM=${this.config.teamId}`,
      `CODE_SIGN_IDENTITY=${this.config.signingIdentity}`
    ];

    if (this.config.provisioningProfile) {
      args.push(`PROVISIONING_PROFILE_SPECIFIER=${this.config.provisioningProfile}`);
    }

    const result = await this.runCommand(
      jobId,
      'xcodebuild',
      args,
      iosDir,
      'archive'
    );

    if (result.code !== 0) {
      // Check for common errors
      if (result.stderr.includes('No signing certificate')) {
        throw new Error('Code signing failed: No signing certificate found. Run setup-signing.sh');
      }
      if (result.stderr.includes('Provisioning profile')) {
        throw new Error('Code signing failed: Provisioning profile not found or invalid');
      }
      throw new Error(`xcodebuild archive failed with exit code ${result.code}`);
    }

    // Verify archive was created
    if (!fs.existsSync(archivePath)) {
      throw new Error('Archive was not created');
    }

    this.jobManager.addLog(jobId, 'success', `Archive created: ${archivePath}`, 'archive');
    return archivePath;
  }

  /**
   * Run xcodebuild export
   */
  async runXcodeExport(jobId, projectPath, archivePath) {
    this.jobManager.updateStatus(jobId, 'exporting');
    this.jobManager.addLog(jobId, 'info', 'Exporting IPA...', 'export');

    const buildDir = path.join(projectPath, 'build');
    const exportDir = path.join(buildDir, 'export');
    fs.ensureDirSync(exportDir);

    // Create ExportOptions.plist
    const exportOptionsPath = await this.createExportOptions(projectPath);

    const result = await this.runCommand(
      jobId,
      'xcodebuild',
      [
        '-exportArchive',
        '-archivePath', archivePath,
        '-exportOptionsPlist', exportOptionsPath,
        '-exportPath', exportDir
      ],
      projectPath,
      'export'
    );

    if (result.code !== 0) {
      throw new Error(`xcodebuild export failed with exit code ${result.code}`);
    }

    // Find the IPA file
    const files = fs.readdirSync(exportDir);
    const ipaFile = files.find(f => f.endsWith('.ipa'));

    if (!ipaFile) {
      throw new Error('IPA file was not created');
    }

    const ipaPath = path.join(exportDir, ipaFile);
    this.jobManager.addLog(jobId, 'success', `IPA exported: ${ipaPath}`, 'export');

    return ipaPath;
  }

  /**
   * Upload to App Store Connect via Fastlane
   */
  async uploadToAppStore(jobId, ipaPath) {
    this.jobManager.updateStatus(jobId, 'uploading');
    this.jobManager.addLog(jobId, 'info', 'Uploading to App Store Connect...', 'upload');

    const result = await this.runCommand(
      jobId,
      'fastlane',
      ['pilot', 'upload', '--ipa', ipaPath, '--skip_waiting_for_build_processing'],
      path.dirname(ipaPath),
      'upload'
    );

    if (result.code !== 0) {
      throw new Error(`Fastlane upload failed with exit code ${result.code}`);
    }

    this.jobManager.addLog(jobId, 'success', 'Uploaded to App Store Connect', 'upload');
  }

  /**
   * Find Xcode workspace and scheme
   */
  async findXcodeProject(iosDir) {
    // Find .xcworkspace
    const files = fs.readdirSync(iosDir);
    const workspace = files.find(f => f.endsWith('.xcworkspace'));

    if (!workspace) {
      throw new Error('No .xcworkspace found in ios directory');
    }

    // Scheme is usually the app name without extension
    const scheme = workspace.replace('.xcworkspace', '');

    return {
      workspace: path.join(iosDir, workspace),
      scheme
    };
  }

  /**
   * Create ExportOptions.plist for the project
   */
  async createExportOptions(projectPath) {
    // Read app.json to get bundle ID
    const appJsonPath = path.join(projectPath, 'app.json');
    let bundleId = 'com.example.app';

    if (fs.existsSync(appJsonPath)) {
      const appJson = fs.readJsonSync(appJsonPath);
      bundleId = appJson.expo?.ios?.bundleIdentifier || bundleId;
    }

    const exportOptions = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>method</key>
    <string>app-store</string>
    <key>teamID</key>
    <string>${this.config.teamId}</string>
    <key>uploadSymbols</key>
    <true/>
    <key>signingStyle</key>
    <string>manual</string>
    <key>provisioningProfiles</key>
    <dict>
        <key>${bundleId}</key>
        <string>${this.config.provisioningProfile}</string>
    </dict>
</dict>
</plist>`;

    const exportOptionsPath = path.join(projectPath, 'ExportOptions.plist');
    fs.writeFileSync(exportOptionsPath, exportOptions);

    return exportOptionsPath;
  }

  /**
   * Cancel current build
   */
  cancelCurrentBuild() {
    if (this.currentProcess) {
      this.currentProcess.kill('SIGTERM');
      return true;
    }
    return false;
  }
}

export default BuildWorker;
