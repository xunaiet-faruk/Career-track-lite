const express = require('express');
const app = express();
const port = process.env.PORT || 3000;
const cors = require('cors');
require('dotenv').config();
const dns = require('dns');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const nodemailer = require('nodemailer');
const cron = require('node-cron');
const { GoogleGenAI } = require('@google/genai');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

dns.setServers(['8.8.8.8', '8.8.4.4']);

app.use(cors({
    origin: [
        "http://localhost:5173",
        "https://careertrack-lite.web.app"
    ],
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    credentials: true
}));
app.use(express.json());
app.use('/uploads', express.static('uploads'));

const uploadDir = './uploads';
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir);
}

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, uploadDir);
    },
    filename: function (req, file, cb) {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
    }
});

const fileFilter = (req, file, cb) => {
    const allowedTypes = ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain'];
    if (allowedTypes.includes(file.mimetype)) {
        cb(null, true);
    } else {
        cb(new Error('Only PDF, DOC, DOCX, and TXT files are allowed'), false);
    }
};

const upload = multer({
    storage: storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: fileFilter
});

// Video upload for mock interviews (memory storage)
const videoUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 20 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const baseType = (file.mimetype || '').split(';')[0].trim().toLowerCase();
        const allowed = ['video/webm', 'video/mp4', 'video/ogg'];
        if (allowed.includes(baseType)) {
            cb(null, true);
        } else {
            cb(new Error(`Unsupported video type: ${file.mimetype}`), false);
        }
    }
});

const imageStorage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, uploadDir);
    },
    filename: function (req, file, cb) {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, 'photo-' + uniqueSuffix + path.extname(file.originalname));
    }
});

const imageFileFilter = (req, file, cb) => {
    const allowedImageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
    if (allowedImageTypes.includes(file.mimetype)) {
        cb(null, true);
    } else {
        cb(new Error('Only JPG, PNG, and WEBP images are allowed'), false);
    }
};

const uploadImage = multer({
    storage: imageStorage,
    limits: { fileSize: 3 * 1024 * 1024 },
    fileFilter: imageFileFilter
});

const uri = `mongodb+srv://${process.env.USER_NAME}:${process.env.USER_PASS}@cluster0.ot66xwb.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    },
});

let applicationsCollection;
let resumesCollection;
let learningPlansCollection;
let coverLettersCollection;
let mockInterviewsCollection; // Moved to global scope

// ==================== DATABASE CONNECTION ====================
async function run() {
    try {
        await client.connect();
        await client.db("admin").command({ ping: 1 });
        console.log("✅ Connected to MongoDB");
        
        applicationsCollection = client.db("careerTrackLiteDB").collection("addapplication");
        resumesCollection = client.db("careerTrackLiteDB").collection("resumes");
        learningPlansCollection = client.db("careerTrackLiteDB").collection("learningplans");
        coverLettersCollection = client.db("careerTrackLiteDB").collection("coverletters");
        mockInterviewsCollection = client.db("careerTrackLiteDB").collection("mockinterviews");

        console.log("📁 Collections ready:");
        console.log("  - applications: ✅");
        console.log("  - resumes: ✅");
        console.log("  - learningPlans: ✅");
        console.log("  - coverLetters: ✅");
        console.log("  - mockInterviews: ✅");
    } catch (error) {
        console.error("❌ MongoDB Connection Error:", error);
    }
}
run().catch(console.dir);

// ==================== HELPER FUNCTIONS ====================
const getInterviewDate = (app) => app.interviewDate || app.appDate;
const getJobRole = (app) => app.jobRole || app.jobTitle;

const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
    },
    tls: {
        rejectUnauthorized: false
    }
});

const genAI = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const GEMINI_MODEL = 'gemini-2.0-flash';

async function generateWithGemini(prompt) {
    const response = await genAI.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt
    });
    return response.text;
}

async function generateWithGeminiMultimodal(parts) {
    const response = await genAI.models.generateContent({
        model: GEMINI_MODEL,
        contents: [{ role: 'user', parts }]
    });
    return response.text;
}

const BDT_OFFSET_HOURS = 6;

function getInterviewDateTimeUTC(dateStr, timeStr) {
    if (!dateStr) return null;
    const [year, month, day] = dateStr.split('-').map(Number);
    const [hour, minute] = (timeStr || '00:00').split(':').map(Number);
    return new Date(Date.UTC(year, month - 1, day, hour - BDT_OFFSET_HOURS, minute || 0));
}

function getHoursLeftLabel(dateStr, timeStr) {
    const target = getInterviewDateTimeUTC(dateStr, timeStr);
    if (!target || !timeStr) return null;
    const diffMs = target.getTime() - Date.now();
    if (diffMs <= 0) return 'Interview time has passed';
    const totalMinutes = Math.round(diffMs / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours <= 0) return `${minutes} minute${minutes === 1 ? '' : 's'} left`;
    return `${hours}h ${minutes}m left`;
}

async function analyzeInterviewDate(interviewDate) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const interview = new Date(interviewDate);
    interview.setHours(0, 0, 0, 0);
    const diffTime = interview - today;
    const daysLeft = Math.round(diffTime / (1000 * 60 * 60 * 24));

    let status = '';
    if (daysLeft < 0) {
        status = 'passed';
    } else if (daysLeft === 0) {
        status = 'today';
    } else if (daysLeft <= 2) {
        status = 'urgent';
    } else if (daysLeft <= 5) {
        status = 'soon';
    } else {
        status = 'enough';
    }
    return { daysLeft, status };
}

function clampScore(n) {
    const num = Number(n);
    if (isNaN(num)) return 65;
    return Math.max(0, Math.min(100, Math.round(num)));
}

// ==================== MOCK INTERVIEW ROUTES ====================
function registerMockInterviewRoutes(app) {
    app.post('/api/mock-interview/setup', async (req, res) => {
        try {
            if (!mockInterviewsCollection) {
                return res.status(503).json({ success: false, message: 'Database not ready yet, please retry in a moment' });
            }
            const { userEmail, jobRole, experienceLevel, interviewType, difficulty, questionCount } = req.body;
 
            if (!userEmail || !jobRole) {
                return res.status(400).json({ success: false, message: 'userEmail and jobRole are required' });
            }
 
            const questions = await generateMockInterviewQuestions({
                jobRole,
                experienceLevel: experienceLevel || 'Mid',
                interviewType: interviewType || 'Mixed',
                difficulty: difficulty || 'Medium',
                questionCount: questionCount || 6
            });
 
            const interviewDoc = {
                userEmail,
                jobRole,
                experienceLevel: experienceLevel || 'Mid',
                interviewType: interviewType || 'Mixed',
                difficulty: difficulty || 'Medium',
                questions,
                answers: [],
                status: 'active',
                startedAt: new Date().toISOString(),
                createdAt: new Date()
            };
 
            const result = await mockInterviewsCollection.insertOne(interviewDoc);
            interviewDoc._id = result.insertedId;
 
            res.json({ success: true, data: interviewDoc });
        } catch (error) {
            console.error('❌ Setup interview error:', error);
            res.status(500).json({ success: false, message: error.message });
        }
    });

    // FIXED: analyze-answer route with better error handling
    app.post('/api/mock-interview/:id/analyze-answer', videoUpload.single('video'), async (req, res) => {
        try {
            console.log(`🔍 Analyzing answer for interview: ${req.params.id}`);
            
            if (!mockInterviewsCollection) {
                console.error('❌ mockInterviewsCollection not initialized');
                return res.status(503).json({ 
                    success: false, 
                    message: 'Database not ready yet, please retry in a moment' 
                });
            }

            const { id } = req.params;
            const { questionIndex, clientHeuristics } = req.body;

            if (!req.file) {
                console.error('❌ No video file uploaded');
                return res.status(400).json({ 
                    success: false, 
                    message: 'No video file uploaded' 
                });
            }

            console.log(`📹 Video received: ${req.file.size} bytes, type: ${req.file.mimetype}`);

            const interview = await mockInterviewsCollection.findOne({ _id: new ObjectId(id) });
            if (!interview) {
                console.error(`❌ Interview not found: ${id}`);
                return res.status(404).json({ 
                    success: false, 
                    message: 'Interview not found' 
                });
            }

            const idx = parseInt(questionIndex);
            if (idx < 0 || idx >= interview.questions.length) {
                console.error(`❌ Invalid question index: ${idx}, total: ${interview.questions.length}`);
                return res.status(400).json({ 
                    success: false, 
                    message: 'Invalid question index' 
                });
            }

            const question = interview.questions[idx];
            const videoBuffer = req.file.buffer;
            const mimeType = req.file.mimetype;

            console.log(`🤖 Analyzing with Gemini for question ${idx + 1}...`);
            
            try {
                const geminiScores = await analyzeAnswerVideoWithGemini({
                    videoBuffer,
                    mimeType,
                    question: question.question,
                    jobRole: interview.jobRole,
                    idealAnswerPoints: question.idealAnswerPoints || []
                });

                const heuristics = clientHeuristics ? JSON.parse(clientHeuristics) : {};
                const mergedScores = mergeAnswerScores(geminiScores, heuristics);

                const answerData = {
                    questionIndex: idx,
                    question: question.question,
                    scores: mergedScores,
                    analyzedAt: new Date().toISOString()
                };

                await mockInterviewsCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $push: { answers: answerData } }
                );

                console.log(`✅ Answer ${idx + 1} analyzed successfully`);
                res.json({ success: true, data: answerData });
                
            } catch (geminiError) {
                console.error('❌ Gemini analysis error:', geminiError);
                // Return fallback analysis instead of failing
                const fallbackScores = getFallbackAnswerAnalysis();
                
                const heuristics = clientHeuristics ? JSON.parse(clientHeuristics) : {};
                const mergedScores = mergeAnswerScores(fallbackScores, heuristics);

                const answerData = {
                    questionIndex: idx,
                    question: question.question,
                    scores: mergedScores,
                    analyzedAt: new Date().toISOString(),
                    isFallback: true
                };

                await mockInterviewsCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $push: { answers: answerData } }
                );

                res.json({ success: true, data: answerData, warning: 'Used fallback analysis' });
            }
        } catch (error) {
            console.error('❌ Analyze answer error:', error);
            res.status(500).json({ 
                success: false, 
                message: error.message,
                stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
            });
        }
    });
 
    app.post('/api/mock-interview/:id/finish', async (req, res) => {
        try {
            if (!mockInterviewsCollection) {
                return res.status(503).json({ success: false, message: 'Database not ready yet, please retry in a moment' });
            }
            const { id } = req.params;
 
            const interview = await mockInterviewsCollection.findOne({ _id: new ObjectId(id) });
            if (!interview) {
                return res.status(404).json({ success: false, message: 'Interview not found' });
            }
 
            const summary = await generateOverallSummary(interview);
            const overallScores = computeOverallScores(interview.answers || []);
 
            const report = {
                overallScores,
                summary,
                completedAt: new Date().toISOString()
            };
 
            await mockInterviewsCollection.updateOne(
                { _id: new ObjectId(id) },
                { $set: { status: 'completed', report, completedAt: new Date().toISOString() } }
            );
 
            res.json({ success: true, data: report });
        } catch (error) {
            console.error('❌ Finish interview error:', error);
            res.status(500).json({ success: false, message: error.message });
        }
    });

    // ===== SUGGESTED ROLE FOR MOCK INTERVIEW =====
    app.get('/api/mock-interview/suggested-role/:email', async (req, res) => {
        try {
            const { email } = req.params;
            console.log(`🔍 Fetching suggested role for: ${email}`);
            
            if (!applicationsCollection) {
                console.error('❌ applicationsCollection not initialized');
                return res.status(503).json({ 
                    success: false, 
                    message: 'Database not ready' 
                });
            }

            const apps = await applicationsCollection.find({
                userEmail: email,
                status: 'Interview',
                interviewCompleted: { $ne: true }
            }).toArray();

            console.log(`📋 Found ${apps.length} upcoming interviews for ${email}`);

            if (!apps.length) {
                return res.json({ success: true, data: null });
            }

            const withDays = await Promise.all(apps.map(async a => {
                const dateValue = getInterviewDate(a);
                if (!dateValue) return null;
                const { daysLeft } = await analyzeInterviewDate(dateValue);
                return { app: a, daysLeft };
            }));

            const upcoming = withDays
                .filter(x => x && x.daysLeft >= 0)
                .sort((a, b) => a.daysLeft - b.daysLeft);

            if (!upcoming.length) {
                return res.json({ success: true, data: null });
            }

            const best = upcoming[0];
            console.log(`✅ Suggested role: ${best.app.jobRole} at ${best.app.companyName} (${best.daysLeft} days left)`);
            
            res.json({
                success: true,
                data: {
                    applicationId: best.app._id,
                    jobRole: getJobRole(best.app),
                    companyName: best.app.companyName,
                    interviewDate: getInterviewDate(best.app),
                    daysLeft: best.daysLeft
                }
            });
        } catch (error) {
            console.error('❌ Suggested role error:', error);
            res.status(500).json({ 
                success: false, 
                message: error.message,
                stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
            });
        }
    });
}

app.post('/api/mock-interview/:id/analyze-answer', videoUpload.single('video'), async (req, res) => {
    try {
        console.log(`🔍 Analyzing answer for interview: ${req.params.id}`);
        
        if (!mockInterviewsCollection) {
            console.error('❌ mockInterviewsCollection not initialized');
            return res.status(503).json({ 
                success: false, 
                message: 'Database not ready yet, please retry in a moment' 
            });
        }

        const { id } = req.params;
        const { questionIndex, clientHeuristics } = req.body;

        if (!req.file) {
            console.error('❌ No video file uploaded');
            return res.status(400).json({ 
                success: false, 
                message: 'No video file uploaded' 
            });
        }

        console.log(`📹 Video received: ${req.file.size} bytes, type: ${req.file.mimetype}`);

        const interview = await mockInterviewsCollection.findOne({ _id: new ObjectId(id) });
        if (!interview) {
            console.error(`❌ Interview not found: ${id}`);
            return res.status(404).json({ 
                success: false, 
                message: 'Interview not found' 
            });
        }

        const idx = parseInt(questionIndex);
        if (idx < 0 || idx >= interview.questions.length) {
            console.error(`❌ Invalid question index: ${idx}, total: ${interview.questions.length}`);
            return res.status(400).json({ 
                success: false, 
                message: 'Invalid question index' 
            });
        }

        const question = interview.questions[idx];
        const videoBuffer = req.file.buffer;
        const mimeType = req.file.mimetype;

        console.log(`🤖 Analyzing with Gemini for question ${idx + 1}...`);
        
        try {
            const geminiScores = await analyzeAnswerVideoWithGemini({
                videoBuffer,
                mimeType,
                question: question.question,
                jobRole: interview.jobRole,
                idealAnswerPoints: question.idealAnswerPoints || []
            });

            const heuristics = clientHeuristics ? JSON.parse(clientHeuristics) : {};
            const mergedScores = mergeAnswerScores(geminiScores, heuristics);

            const answerData = {
                questionIndex: idx,
                question: question.question,
                scores: mergedScores,
                analyzedAt: new Date().toISOString()
            };

            await mockInterviewsCollection.updateOne(
                { _id: new ObjectId(id) },
                { $push: { answers: answerData } }
            );

            console.log(`✅ Answer ${idx + 1} analyzed successfully`);
            res.json({ success: true, data: answerData });
            
        } catch (geminiError) {
            console.error('❌ Gemini analysis error:', geminiError);
            // Return fallback analysis instead of failing
            const fallbackScores = {
                communication: 70,
                speakingClarity: 70,
                voiceConfidence: 70,
                answerQuality: 65,
                fillerWordCount: 0,
                transcriptSummary: 'Analysis unavailable — using baseline estimate.',
                feedback: ['Try to structure your answer with a clear beginning, middle, and end.', 'Practice reducing filler words like "um" and "uh".']
            };
            
            const heuristics = clientHeuristics ? JSON.parse(clientHeuristics) : {};
            const mergedScores = mergeAnswerScores(fallbackScores, heuristics);

            const answerData = {
                questionIndex: idx,
                question: question.question,
                scores: mergedScores,
                analyzedAt: new Date().toISOString(),
                isFallback: true
            };

            await mockInterviewsCollection.updateOne(
                { _id: new ObjectId(id) },
                { $push: { answers: answerData } }
            );

            res.json({ success: true, data: answerData, warning: 'Used fallback analysis' });
        }
    } catch (error) {
        console.error('❌ Analyze answer error:', error);
        res.status(500).json({ 
            success: false, 
            message: error.message,
            stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
        });
    }
});



// ==================== MOCK INTERVIEW FUNCTIONS ====================
const INTERVIEW_TYPE_MIX = {
    Technical: { technical: 7, behavioral: 2, situational: 1 },
    HR: { technical: 0, behavioral: 6, situational: 4 },
    Behavioral: { technical: 1, behavioral: 7, situational: 2 },
    Mixed: { technical: 4, behavioral: 3, situational: 3 }
};

async function generateMockInterviewQuestions({ jobRole, experienceLevel, interviewType, difficulty, questionCount }) {
    const count = Math.min(Math.max(Number(questionCount) || 6, 3), 12);
    const mix = INTERVIEW_TYPE_MIX[interviewType] || INTERVIEW_TYPE_MIX.Mixed;

    const prompt = `
You are a senior interview panelist conducting a ${difficulty || 'Medium'} difficulty, ${interviewType || 'Mixed'} interview
for a ${experienceLevel || 'Mid'}-level "${jobRole}" candidate.

Generate EXACTLY ${count} interview questions, roughly matching this mix (adjust proportionally to ${count} total):
- Technical/role-specific: ~${mix.technical}
- Behavioral: ~${mix.behavioral}
- Situational/problem-solving: ~${mix.situational}

For each question also return:
- "category": one of "Technical", "Behavioral", "Situational"
- "suggestedTimeSeconds": a fair amount of time to answer well (60-180), scaled to ${difficulty || 'Medium'} difficulty
- "idealAnswerPoints": 2-3 short bullet strings on what a strong answer should cover (for later grading, NOT shown to the candidate while answering)

Return ONLY a JSON array, no other text:
[
  {"question": "...", "category": "Technical", "suggestedTimeSeconds": 120, "idealAnswerPoints": ["...", "..."]}
]
`;

    try {
        const response = await generateWithGemini(prompt);
        const jsonMatch = response.match(/\[[\s\S]*\]/);
        if (!jsonMatch) return getFallbackMockQuestions(jobRole, count);

        const parsed = JSON.parse(jsonMatch[0]);
        const valid = parsed.filter(q => q.question && typeof q.question === 'string');
        if (valid.length < Math.min(3, count)) return getFallbackMockQuestions(jobRole, count);

        return valid.slice(0, count).map((q, i) => ({
            index: i,
            question: q.question,
            category: q.category || 'Behavioral',
            suggestedTimeSeconds: Number(q.suggestedTimeSeconds) > 0 ? Number(q.suggestedTimeSeconds) : 120,
            idealAnswerPoints: Array.isArray(q.idealAnswerPoints) ? q.idealAnswerPoints : []
        }));
    } catch (error) {
        console.error('❌ Mock interview question generation error:', error.message);
        return getFallbackMockQuestions(jobRole, count);
    }
}

function getFallbackMockQuestions(jobRole, count) {
    const base = [
        { question: `Tell me about yourself and what draws you to this ${jobRole} role.`, category: 'Behavioral' },
        { question: `Walk me through a challenging project related to ${jobRole} and how you handled it.`, category: 'Situational' },
        { question: `What are the core skills required for a ${jobRole}, and how do you rate yourself on each?`, category: 'Technical' },
        { question: `Describe a time you disagreed with a teammate or manager. How did you resolve it?`, category: 'Behavioral' },
        { question: `How would you approach solving a problem you've never seen before in this field?`, category: 'Situational' },
        { question: `Where do you see yourself in 3-5 years as a ${jobRole}?`, category: 'Behavioral' },
        { question: `What's a mistake you made in a past role and what did you learn from it?`, category: 'Behavioral' },
        { question: `How do you prioritize when you have multiple deadlines at once?`, category: 'Situational' },
        { question: `What tools or technologies do you rely on most as a ${jobRole}, and why?`, category: 'Technical' },
        { question: `Why should we hire you over another ${jobRole} candidate?`, category: 'Behavioral' },
        { question: `Describe your ideal team and work environment.`, category: 'Behavioral' },
        { question: `How do you handle receiving critical feedback on your work?`, category: 'Behavioral' }
    ];
    return base.slice(0, count).map((q, i) => ({
        index: i, question: q.question, category: q.category, suggestedTimeSeconds: 120, idealAnswerPoints: []
    }));
}

async function analyzeAnswerVideoWithGemini({ videoBuffer, mimeType, question, jobRole, idealAnswerPoints }) {
    try {
        const base64Video = videoBuffer.toString('base64');
        
        // Check if video is too large
        if (base64Video.length > 20 * 1024 * 1024) {
            console.warn('⚠️ Video too large for Gemini analysis');
            return getFallbackAnswerAnalysis();
        }

        const prompt = `
You are an expert interview coach. Watch and listen to this video of a candidate answering an interview
question for a "${jobRole}" position.

QUESTION ASKED: "${question}"
${idealAnswerPoints && idealAnswerPoints.length ? `WHAT A STRONG ANSWER SHOULD COVER: ${idealAnswerPoints.join('; ')}` : ''}

Evaluate the candidate's SPOKEN answer only (do not comment on appearance/visuals — that's assessed separately).

IMPORTANT — pay close attention to how much the candidate actually said:
- A short, vague, or one-line answer should score LOWER on answerQuality and communication,
  even if technically correct, because it shows lack of elaboration.
- A thorough answer with specific examples, structure, and reasoning should score higher.
- In "feedback", explicitly name what depth/detail is missing (e.g. "you gave a one-sentence
  answer without an example — try explaining a real project where you applied this") rather
  than generic advice.

Score each category 0-100:
- communication: fluency, grammar, vocabulary, sentence structure
- speakingClarity: pace, pronunciation clarity, use of filler words (uh/um/like)
- voiceConfidence: how confident/steady the voice/tone sounds
- answerQuality: relevance to the question, accuracy, completeness, and DEPTH of explanation

Also estimate:
- fillerWordCount: rough count of filler words used
- wordCountEstimate: rough estimate of how many words the candidate spoke
- transcriptSummary: 1-2 sentence summary of what they actually said
- feedback: 2-3 short, specific, actionable coaching tips — reference the actual depth/length
  of their answer and what to add next time (e.g. missing example, missing structure, too brief)

Return ONLY this JSON, no other text:
{
  "communication": 0,
  "speakingClarity": 0,
  "voiceConfidence": 0,
  "answerQuality": 0,
  "fillerWordCount": 0,
  "wordCountEstimate": 0,
  "transcriptSummary": "",
  "feedback": ["", ""]
}
`;

        console.log(`🤖 Sending ${Math.round(base64Video.length / 1024)}KB video to Gemini...`);
        
        const text = await generateWithGeminiMultimodal([
            { inlineData: { mimeType, data: base64Video } },
            { text: prompt }
        ]);
        
        console.log('📝 Gemini response received, parsing...');
        
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
            console.warn('⚠️ No JSON found in Gemini response');
            return getFallbackAnswerAnalysis();
        }
        
        const parsed = JSON.parse(jsonMatch[0]);
        return {
            communication: clampScore(parsed.communication),
            speakingClarity: clampScore(parsed.speakingClarity),
            voiceConfidence: clampScore(parsed.voiceConfidence),
            answerQuality: clampScore(parsed.answerQuality),
            fillerWordCount: Number(parsed.fillerWordCount) || 0,
            wordCountEstimate: Number(parsed.wordCountEstimate) || 0,
            transcriptSummary: parsed.transcriptSummary || '',
            feedback: Array.isArray(parsed.feedback) ? parsed.feedback : []
        };
    } catch (error) {
        console.error('❌ Gemini video analysis error:', error.message);
        return getFallbackAnswerAnalysis();
    }
}

function getFallbackAnswerAnalysis() {
    return {
        communication: 70, 
        speakingClarity: 70, 
        voiceConfidence: 70, 
        answerQuality: 65,
        fillerWordCount: 0,
        wordCountEstimate: 0,
        transcriptSummary: 'Analysis unavailable — using baseline estimate.',
        feedback: [
            'Try to structure your answer with a clear beginning, middle, and end.',
            'Practice reducing filler words like "um" and "uh".',
            'Add specific examples to support your points.'
        ]
    };
}

function getFallbackAnswerAnalysis() {
    return {
        communication: 70, speakingClarity: 70, voiceConfidence: 70, answerQuality: 65,
        fillerWordCount: 0,
        transcriptSummary: 'Analysis unavailable — using baseline estimate.',
        feedback: ['Try to structure your answer with a clear beginning, middle, and end.', 'Practice reducing filler words like "um" and "uh".']
    };
}

function mergeAnswerScores(geminiScores, clientHeuristics) {
    const ch = clientHeuristics || {};
    const eyeContact = clampScore(ch.eyeContactScore);
    const facialExpression = clampScore(ch.facialExpressionScore);
    const bodyLanguage = clampScore(ch.bodyLanguageScore);

    const confidence = clampScore((geminiScores.voiceConfidence * 0.6) + (facialExpression * 0.2) + (eyeContact * 0.2));

    const categoryScores = {
        communication: geminiScores.communication,
        speakingClarity: geminiScores.speakingClarity,
        answerQuality: geminiScores.answerQuality,
        eyeContact,
        facialExpression,
        bodyLanguage,
        confidence
    };

    const overall = clampScore(
        Object.values(categoryScores).reduce((a, b) => a + b, 0) / Object.values(categoryScores).length
    );

    return {
        ...categoryScores,
        overall,
        fillerWordCount: geminiScores.fillerWordCount,
        transcriptSummary: geminiScores.transcriptSummary,
        feedback: geminiScores.feedback
    };
}

async function generateOverallSummary(interviewDoc) {
    const answered = interviewDoc.answers || [];
    if (answered.length === 0) {
        return { strengths: [], weaknesses: [], recommendation: 'No answers were recorded.' };
    }

    const avg = (key) => Math.round(answered.reduce((sum, a) => sum + (a.scores?.[key] || 0), 0) / answered.length);

    const summaryPrompt = `
A candidate completed a ${interviewDoc.interviewType} mock interview for a "${interviewDoc.jobRole}" role
(${interviewDoc.experienceLevel} level, ${interviewDoc.difficulty} difficulty).

Average scores across all ${answered.length} questions:
- Communication: ${avg('communication')}
- Speaking Clarity: ${avg('speakingClarity')}
- Answer Quality: ${avg('answerQuality')}
- Eye Contact: ${avg('eyeContact')}
- Facial Expression: ${avg('facialExpression')}
- Body Language: ${avg('bodyLanguage')}
- Confidence: ${avg('confidence')}

Per-question transcript summaries: ${answered.map((a, i) => `Q${i + 1}: ${a.scores?.transcriptSummary || 'N/A'}`).join(' | ')}

Based on this, return ONLY this JSON:
{
  "strengths": ["...", "...", "..."],
  "weaknesses": ["...", "...", "..."],
  "recommendation": "One encouraging but honest sentence summarizing overall performance and next step."
}
`;

    try {
        const text = await generateWithGemini(summaryPrompt);
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (!jsonMatch) throw new Error('no json');
        return JSON.parse(jsonMatch[0]);
    } catch (error) {
        console.error('❌ Overall summary generation error:', error.message);
        return {
            strengths: ['Completed the full mock interview'],
            weaknesses: ['Summary generation unavailable this time'],
            recommendation: 'Review your per-question feedback above and try another session to track improvement.'
        };
    }
}

function computeOverallScores(answers) {
    const categories = ['communication', 'speakingClarity', 'answerQuality', 'eyeContact', 'facialExpression', 'bodyLanguage', 'confidence'];
    const result = {};
    categories.forEach(cat => {
        result[cat] = answers.length
            ? Math.round(answers.reduce((sum, a) => sum + (a.scores?.[cat] || 0), 0) / answers.length)
            : 0;
    });
    result.overall = answers.length
        ? Math.round(categories.reduce((sum, cat) => sum + result[cat], 0) / categories.length)
        : 0;
    return result;
}

// ==================== AI INTERVIEW QA FUNCTIONS ====================
async function generateInterviewQA(jobRole, companyName) {
    if (!jobRole || jobRole.trim() === '') {
        console.warn('⚠️ No job role provided, using generic questions');
        return getGenericFallbackQuestions();
    }

    const role = jobRole.trim();
    const company = companyName?.trim() || 'the company';

    const prompt = `
You are a senior technical interviewer specializing in ${role} roles. 
Generate EXACTLY 10 interview questions and comprehensive answers for a "${role}" position at "${company}".

CRITICAL REQUIREMENTS:
1. Questions MUST be specific to ${role} role - no generic questions
2. Include a mix of:
   - 4 technical questions specific to ${role} technologies and concepts
   - 3 behavioral questions relevant to ${role} professionals
   - 2 situational/problem-solving questions for ${role} scenarios
   - 1 culture/fit question tailored to ${role} roles

3. Each answer should be:
   - Detailed and comprehensive (minimum 2-3 sentences)
   - Professional and well-structured
   - Include specific examples where applicable

4. Make questions relevant to ${role} industry standards and best practices

Return ONLY a JSON array with exactly 10 objects:
[
  {"question": "Specific ${role} question here?", "answer": "Detailed answer here..."},
  ...
]

Generate questions NOW for ${role} role at ${company}. Return ONLY the JSON array, no other text.`;

    try {
        console.log(`🤖 Generating ${role}-specific questions for ${company}...`);
        const response = await generateWithGemini(prompt);
        
        const jsonMatch = response.match(/\[[\s\S]*\]/);
        if (!jsonMatch) {
            console.warn('⚠️ No JSON found in AI response, using fallback');
            return getRoleSpecificFallback(role, company);
        }

        try {
            const questions = JSON.parse(jsonMatch[0]);
            
            if (!Array.isArray(questions) || questions.length < 8) {
                console.warn('⚠️ Invalid questions array length, using fallback');
                return getRoleSpecificFallback(role, company);
            }

            const validQuestions = questions.filter(q => 
                q.question && 
                q.answer && 
                typeof q.question === 'string' && 
                typeof q.answer === 'string' &&
                q.question.length > 10 &&
                q.answer.length > 20
            );

            if (validQuestions.length >= 8) {
                console.log(`✅ Generated ${validQuestions.length} valid questions for ${role}`);
                while (validQuestions.length < 10) {
                    validQuestions.push({
                        question: `What's your experience with ${role} technologies?`,
                        answer: `I have extensive experience with ${role} technologies including...`
                    });
                }
                return validQuestions.slice(0, 10);
            }

            console.warn('⚠️ Questions failed validation, using fallback');
            return getRoleSpecificFallback(role, company);

        } catch (parseError) {
            console.error('❌ JSON Parse Error:', parseError);
            return getRoleSpecificFallback(role, company);
        }

    } catch (error) {
        console.error('❌ AI Generation Error:', error.message);
        return getRoleSpecificFallback(role, company);
    }
}

function getRoleSpecificFallback(jobRole, companyName) {
    const role = jobRole.toLowerCase();
    const company = companyName || 'our company';
    
    const genericQuestions = [
        {
            question: `What experience do you have with ${jobRole}?`,
            answer: `I have extensive experience in ${jobRole}, having worked on multiple projects that required ${jobRole} expertise. My background includes both theoretical knowledge and practical implementation.`
        },
        {
            question: `How do you stay updated with the latest ${jobRole} trends?`,
            answer: `I regularly follow industry blogs, attend webinars, and participate in professional communities. I also take online courses to keep my ${jobRole} skills current.`
        },
        {
            question: `Describe a challenging ${jobRole} project you worked on.`,
            answer: `I worked on a complex ${jobRole} project where I had to overcome various challenges. I overcame this by implementing best practices and leveraging my ${jobRole} expertise, resulting in delivering the project on time and exceeding expectations.`
        },
        {
            question: `What tools and technologies do you use in ${jobRole}?`,
            answer: `I use industry-standard tools including various ${jobRole} tools. I'm also proficient in complementary technologies that enhance my ${jobRole} work.`
        },
        {
            question: `How do you handle tight deadlines in ${jobRole} projects?`,
            answer: `I prioritize tasks effectively, communicate clearly with stakeholders, and break down large projects into manageable chunks to meet deadlines.`
        },
        {
            question: `What's your approach to problem-solving in ${jobRole}?`,
            answer: `I follow a systematic approach: analyze the problem, research possible solutions, implement the best one, and test thoroughly before deployment.`
        },
        {
            question: `How do you collaborate with team members in ${jobRole} projects?`,
            answer: `I believe in open communication, regular updates, and collaborative problem-solving. I use various collaboration tools for effective teamwork.`
        },
        {
            question: `What's your biggest achievement in ${jobRole}?`,
            answer: `My biggest achievement was successfully delivering a ${jobRole} project that saved time and resources, resulting in measurable improvements in efficiency and quality.`
        },
        {
            question: `How do you handle feedback and criticism in your ${jobRole} work?`,
            answer: `I welcome constructive feedback as an opportunity to grow. I always take time to understand the feedback and implement improvements in my work.`
        },
        {
            question: `Why do you want to work at ${company} as a ${jobRole}?`,
            answer: `I'm impressed by ${company}'s reputation and culture. I believe my ${jobRole} skills would allow me to contribute meaningfully to your team's success.`
        }
    ];

    return genericQuestions;
}

function getGenericFallbackQuestions() {
    return [
        {
            question: "Tell me about yourself and your professional background?",
            answer: "I'm a dedicated professional with a strong background in my field. I'm passionate about continuous learning and delivering high-quality work."
        },
        {
            question: "What are your greatest professional strengths?",
            answer: "My key strengths include problem-solving, adaptability, teamwork, and attention to detail. I'm also a quick learner and effective communicator."
        },
        {
            question: "How do you handle challenging situations at work?",
            answer: "I approach challenges with a positive mindset, break them down into manageable parts, and seek collaboration when needed to find solutions."
        },
        {
            question: "Where do you see yourself in 5 years?",
            answer: "I aim to grow professionally, take on more responsibilities, and become an expert in my field while contributing to organizational success."
        },
        {
            question: "Why are you interested in this position?",
            answer: "I'm excited about this opportunity because it aligns with my skills and career goals. I'm eager to contribute and learn from experienced professionals."
        },
        {
            question: "How do you prioritize your work?",
            answer: "I use a combination of urgency-importance matrix, daily planning, and regular communication with stakeholders to prioritize effectively."
        },
        {
            question: "Tell me about a time you failed and what you learned?",
            answer: "I faced a challenging project where I initially struggled. I learned the importance of better planning and seeking feedback early in the process."
        },
        {
            question: "How do you work in a team environment?",
            answer: "I value collaboration, open communication, and mutual respect. I believe in contributing my best while supporting team members to achieve common goals."
        },
        {
            question: "What motivates you professionally?",
            answer: "I'm motivated by solving challenging problems, continuous learning, and seeing the impact of my work on users and the organization."
        },
        {
            question: "Do you have any questions for us?",
            answer: "I'd love to learn more about the team culture, growth opportunities, and how success is measured in this role."
        }
    ];
}

// ==================== SEND DAILY REMINDER ====================
async function sendDailyReminder(interview) {
    try {
        const dateValue = getInterviewDate(interview);
        const roleValue = getJobRole(interview);

        if (!dateValue) {
            console.log(`⚠️ No interview date found for ${interview.companyName}, skipping reminder`);
            return false;
        }

        const { daysLeft, status } = await analyzeInterviewDate(dateValue);
        
        if (daysLeft < 0 || interview.interviewCompleted) {
            return false;
        }

        const aiMessage = await generateAIReminder(interview, daysLeft, status);
        const userName = interview.userEmail?.split('@')[0] || 'User';
        const hoursLeftLabel = getHoursLeftLabel(dateValue, interview.interviewTime);
        const isFinalReminder = daysLeft === 0;
        
        let qaHtml = '';
        if (roleValue) {
            const qaData = await generateInterviewQA(roleValue, interview.companyName);
            if (qaData && qaData.length > 0) {
                qaHtml = `
                    <div style="background: #f0fdf4; padding: 20px; border-radius: 12px; margin: 20px 0; border-left: 4px solid #22c55e;">
                        <h3 style="color: #166534; margin: 0 0 15px 0;">🎯 Top Interview Questions & Answers for ${roleValue}</h3>
                        ${qaData.map((item, index) => `
                            <div style="background: white; padding: 12px 15px; border-radius: 8px; margin-bottom: 10px; border: 1px solid #e5e7eb;">
                                <p style="font-weight: bold; color: #1e293b; margin: 0 0 5px 0;">Q${index + 1}: ${item.question}</p>
                                <p style="color: #475569; margin: 0; font-size: 14px; line-height: 1.6;">${item.answer}</p>
                            </div>
                        `).join('')}
                    </div>
                `;
            }
        }

        const html = `
            <!DOCTYPE html>
            <html>
            <head>
                <style>
                    body { font-family: 'Segoe UI', Arial, sans-serif; margin: 0; padding: 0; background: #f4f7fc; }
                    .container { max-width: 650px; margin: 20px auto; background: white; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.1); }
                    .header { background: linear-gradient(135deg, #4f46e5, #7c3aed); padding: 25px; text-align: center; color: white; }
                    .header h1 { margin: 0; font-size: 22px; }
                    .header .sub { opacity: 0.9; margin-top: 5px; font-size: 13px; }
                    .badge { display: inline-block; background: rgba(255,255,255,0.2); padding: 4px 12px; border-radius: 20px; margin-top: 8px; font-size: 12px; }
                    .content { padding: 25px; }
                    .countdown { text-align: center; padding: 15px; background: ${daysLeft === 0 ? '#fef2f2' : daysLeft <= 2 ? '#fef3c7' : '#f0fdf4'}; border-radius: 12px; margin: 15px 0; }
                    .countdown .number { font-size: 36px; font-weight: bold; color: ${daysLeft === 0 ? '#dc2626' : daysLeft <= 2 ? '#92400e' : '#166534'}; }
                    .countdown .label { color: ${daysLeft === 0 ? '#dc2626' : daysLeft <= 2 ? '#78350f' : '#14532d'}; font-weight: bold; }
                    .details { background: #f8fafc; padding: 15px; border-radius: 12px; margin: 15px 0; border-left: 4px solid #4f46e5; }
                    .message { background: #eef2ff; padding: 15px; border-radius: 12px; margin: 15px 0; white-space: pre-line; line-height: 1.6; font-size: 14px; }
                    .checklist { background: #fef3c7; padding: 15px; border-radius: 12px; margin: 15px 0; border-left: 4px solid #f59e0b; }
                    .footer { text-align: center; padding: 15px; color: #94a3b8; font-size: 11px; border-top: 1px solid #e2e8f0; }
                    ul { margin: 5px 0 0 20px; }
                </style>
            </head>
            <body>
                <div class="container">
                    <div class="header">
                        <h1>🎯 CareerTrack AI</h1>
                        <div class="sub">Daily Interview Preparation</div>
                        <div class="badge">${status === 'today' ? '🔴 TODAY' : status === 'urgent' ? '🔥 URGENT' : '📅 COUNTDOWN'}</div>
                    </div>
                    <div class="content">
                        <h2 style="color: #1e293b;">Hello ${userName}! 👋</h2>
                        
                        <div class="countdown">
                            <div class="number">${daysLeft}</div>
                            <div class="label">${daysLeft === 0 ? '🎯 TODAY IS THE DAY!' : `${daysLeft} Days Until Interview`}</div>
                        </div>

                        <div class="details">
                            <p><strong>🏢 Company:</strong> ${interview.companyName}</p>
                            ${roleValue ? `<p><strong>🎯 Role:</strong> ${roleValue}</p>` : ''}
                            <p><strong>📅 Date:</strong> ${dateValue || 'Not specified'}</p>
                            <p><strong>⏰ Time:</strong> ${interview.interviewTime || 'Not specified'}${hoursLeftLabel ? ` <span style="color:#4f46e5;">(~${hoursLeftLabel}, Bangladesh Time)</span>` : ''}</p>
                        </div>

                        ${isFinalReminder ? `
                        <div style="text-align: center; padding: 10px; background: #fef2f2; border: 1px solid #fecaca; border-radius: 10px; margin: 15px 0;">
                            <p style="color: #dc2626; font-weight: bold; margin: 0; font-size: 13px;">
                                🏁 This is your final reminder before the interview — good luck!
                            </p>
                        </div>
                        ` : ''}

                        <div class="message">
                            <strong>🤖 AI Daily Tip:</strong>
                            <div style="margin-top: 8px; white-space: pre-line;">${aiMessage}</div>
                        </div>

                        ${qaHtml}

                        <div class="checklist">
                            <strong>✅ Today's Checklist:</strong>
                            <ul>
                                <li>${daysLeft === 0 ? '🎯 Final review of your answers' : '📖 Review one topic today'}</li>
                                <li>💻 ${daysLeft === 0 ? 'Test your tech setup one final time' : 'Practice coding problems'}</li>
                                <li>📝 Prepare questions for the interviewer</li>
                                <li>👔 ${daysLeft === 0 ? 'Lay out your interview outfit' : 'Update your portfolio'}</li>
                            </ul>
                        </div>

                        <div style="text-align: center; margin-top: 15px; padding: 12px; background: #eef2ff; border-radius: 12px;">
                            <p style="color: #4f46e5; font-weight: bold; margin: 0; font-size: 14px;">
                                🌟 Stay consistent. Every day of preparation counts!
                            </p>
                        </div>
                    </div>
                    <div class="footer">
                        <p>🧠 Daily AI-Powered Interview Preparation</p>
                        <p style="color: #cbd5e1;">CareerTrack Lite - Your AI Career Assistant</p>
                    </div>
                </div>
            </body>
            </html>
        `;

        await transporter.sendMail({
            from: `"CareerTrack AI" <${process.env.EMAIL_USER}>`,
            to: interview.userEmail,
            subject: `📚 Day ${daysLeft} - ${interview.companyName} Interview Prep (${roleValue || 'Interview'})`,
            html: html
        });

        console.log(`✅ Reminder email sent to ${interview.userEmail}`);
        return true;
    } catch (error) {
        console.error(`❌ Failed to send email:`, error);
        return false;
    }
}

async function generateAIReminder(interview, daysLeft, status) {
    const prompt = `
You are an interview preparation coach. The user has an interview at ${interview.companyName} for a ${getJobRole(interview)} role in ${daysLeft} days (status: ${status}).

Write a short, encouraging daily reminder/tip (2-3 sentences) that:
- Addresses the ${status} status: ${status === 'today' ? 'final preparation and confidence' : status === 'urgent' ? 'intensive focus' : 'steady progress'}
- Gives one specific actionable tip for today
- Is warm and motivating

Return ONLY the tip text.`;
    
    try {
        const text = await generateWithGemini(prompt);
        return text || `💡 Focus on preparing for your ${getJobRole(interview) || 'upcoming'} interview at ${interview.companyName}. Every day of preparation brings you closer to success!`;
    } catch (error) {
        console.error('AI Reminder Error:', error);
        return `💡 Focus on preparing for your ${getJobRole(interview) || 'upcoming'} interview at ${interview.companyName}. Every day of preparation brings you closer to success!`;
    }
}

// ==================== AI RESUME REVIEW FUNCTIONS ====================
async function analyzeResumeWithAI(resumeText, jobRole) {
    const prompt = `
        You are an expert resume reviewer. Analyze the following resume and provide a detailed evaluation.
        
        Resume Content:
        ${resumeText}
        
        Target Job Role: ${jobRole || 'Not specified'}
        
        Provide a comprehensive analysis with:
        
        1. Overall Score (out of 100) - Calculate based on:
           - Content Quality (25 points)
           - Formatting and Structure (15 points)
           - Keyword Optimization (20 points)
           - Achievement Highlighting (20 points)
           - Relevance to Job Role (20 points)
        
        2. Strengths - List 5 specific strengths of this resume
        
        3. Weaknesses - List 5 areas that need improvement
        
        4. Specific Suggestions - Provide actionable tips to improve:
           - Content improvements
           - Formatting suggestions
           - Keyword additions
           - Achievement rephrasing
        
        5. Missing Keywords - List important keywords missing for ${jobRole || 'this role'}
        
        6. Overall Recommendation - One sentence summary
        
        Format the response as JSON:
        {
            "score": number,
            "strengths": ["strength1", "strength2", ...],
            "weaknesses": ["weakness1", "weakness2", ...],
            "suggestions": ["suggestion1", "suggestion2", ...],
            "missingKeywords": ["keyword1", "keyword2", ...],
            "recommendation": "One sentence recommendation"
        }
        
        Return ONLY valid JSON.
    `;

    try {
        const text = await generateWithGemini(prompt);

        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            return JSON.parse(jsonMatch[0]);
        }
        return getFallbackResumeAnalysis();
    } catch (error) {
        console.error('AI Resume Analysis Error:', error.message);
        return getFallbackResumeAnalysis();
    }
}

function getFallbackResumeAnalysis() {
    return {
        score: 65,
        strengths: [
            "Good professional summary",
            "Relevant experience mentioned",
            "Educational background included",
            "Skills section present",
            "Professional tone maintained"
        ],
        weaknesses: [
            "Lacks specific achievements with metrics",
            "Formatting could be improved",
            "Some sections are too brief",
            "Missing keywords for the role",
            "Could be more targeted"
        ],
        suggestions: [
            "Add quantifiable achievements (e.g., increased sales by 20%)",
            "Use bullet points for better readability",
            "Include more relevant keywords",
            "Expand on your technical skills",
            "Customize for each job application"
        ],
        missingKeywords: [
            "JavaScript",
            "React",
            "Node.js",
            "MongoDB",
            "REST API"
        ],
        recommendation: "A solid resume with room for improvement. Focus on adding measurable achievements and relevant keywords."
    };
}

// ==================== AI COVER LETTER FUNCTIONS ====================
async function generateCoverLetterAI(data) {
    const {
        name, email, phone, location,
        companyName, jobTitle, jobPostUrl, jobLocation,
        education, skills, experience, projects, github, portfolio, linkedin,
        whyJob, whyHire, tone, jobDescription
    } = data;

    const selectedTone = tone || 'professional';
    const toneMap = {
        professional: 'professional and polished',
        friendly: 'warm, friendly, and approachable',
        confident: 'confident, bold, and persuasive'
    };
    const toneDescription = toneMap[selectedTone] || toneMap.professional;

    const prompt = `
You are an expert career coach and professional cover letter writer.

Write a ${toneDescription} cover letter for the following job application. Make it feel genuinely human-written, specific to this candidate and role — not generic or templated.

CANDIDATE
- Name: ${name || 'the candidate'}
- Email: ${email || 'not provided'}
- Phone: ${phone || 'not provided'}
- Location: ${location || 'not provided'}

TARGET ROLE
- Job Title: ${jobTitle}
- Company: ${companyName}
- Job Location: ${jobLocation || 'not provided'}

CANDIDATE BACKGROUND
- Education: ${education || 'not provided'}
- Skills: ${skills || 'not provided'}
- Experience: ${experience || 'not provided'}
- Projects/Portfolio highlights: ${projects || 'not provided'}
- GitHub: ${github || 'not provided'}
- Portfolio website: ${portfolio || 'not provided'}
- LinkedIn: ${linkedin || 'not provided'}

CANDIDATE'S OWN WORDS (weave these naturally into the letter, don't quote verbatim)
- Why they want this job: ${whyJob || 'not provided'}
- Why the company should hire them: ${whyHire || 'not provided'}

JOB DESCRIPTION (use this to tailor the letter to what the employer is actually looking for)
${jobDescription || 'Not provided'}

REQUIREMENTS
- Tone must be ${toneDescription} throughout.
- Structure: engaging opening naming the role and company, 2 body paragraphs connecting the candidate's education/skills/experience/projects to what the job needs, and a confident closing with a call to action.
- Weave in the candidate's skills, projects, and background naturally — don't just list them.
- Address it "Dear Hiring Manager," unless a specific name is given.
- NEVER use placeholder brackets like [Your Name] or [Company Name] — use the actual details given, or phrase generically if something is missing.
- Keep it 280-380 words.
- Do NOT include a header, date, or signature block with contact details — just the letter body starting with the salutation and ending with "Sincerely," followed by the candidate's name.

Return ONLY the cover letter text. No JSON, no markdown, no extra commentary.
`;

    try {
        const text = await generateWithGemini(prompt);
        if (!text || typeof text !== 'string' || text.trim().length === 0) {
            console.warn('⚠️ Empty AI response, using fallback cover letter');
            return getFallbackCoverLetter(data);
        }
        return text.trim();
    } catch (error) {
        console.error('❌ Cover Letter AI Error:', error.message);
        return getFallbackCoverLetter(data);
    }
}

function getFallbackCoverLetter(data) {
    const {
        name, jobTitle, companyName, education, skills,
        experience, projects, github, portfolio, linkedin, whyJob, whyHire
    } = data;

    const applicant = name || 'the applicant';
    const skillsLine = skills ? `with hands-on skills in ${skills}` : 'with a strong technical foundation';
    const eduLine = education ? `a background in ${education}` : 'a relevant academic background';
    const expLine = experience ? ` My experience includes ${experience}.` : '';
    const projLine = projects ? ` I have also worked on projects such as ${projects}, which reflect my practical approach to problem-solving.` : '';
    const whyJobLine = whyJob ? ` ${whyJob}` : '';
    const whyHireLine = whyHire ? ` ${whyHire}` : '';
    const links = [github, portfolio, linkedin].filter(Boolean).join(', ');
    const linksLine = links ? ` You can find more about my work here: ${links}.` : '';

    return `Dear Hiring Manager,

I am writing to express my interest in the ${jobTitle} position at ${companyName}. With ${eduLine} and ${skillsLine}, I am confident I can contribute meaningfully to your team.${expLine}${projLine}${whyJobLine}

I am particularly drawn to ${companyName} because of its reputation and the opportunity to grow alongside a talented team while contributing my skills to real, impactful work.${whyHireLine}${linksLine}

I would welcome the opportunity to discuss how my background aligns with your needs. Thank you for considering my application — I look forward to the possibility of contributing to ${companyName}.

Sincerely,
${applicant}`;
}

// ==================== DAILY LEARNING PLAN FUNCTIONS ====================
async function generateDailyLesson(jobRole, day, totalDays) {
    const prompt = `
You are creating Day ${day} of a ${totalDays}-day learning plan for someone preparing for a ${jobRole} role.

Create a comprehensive lesson that includes:
1. A title
2. A brief introduction/overview
3. 3-5 key learning points (bullet points)
4. A short summary
5. A quiz with 3 multiple-choice questions (each with 4 options and the correct answer index 0-3)
6. An explanation for each answer

Format as JSON:
{
  "title": "Lesson title",
  "introduction": "Brief intro",
  "keyPoints": ["point1", "point2", "point3"],
  "summary": "Brief summary",
  "quiz": [
    {
      "question": "Question text?",
      "options": ["A)", "B)", "C)", "D)"],
      "answer": 0,
      "explanation": "Explanation of correct answer"
    }
  ]
}

Make it focused, practical, and relevant to ${jobRole}. Return ONLY valid JSON.`;

    try {
        const text = await generateWithGemini(prompt);
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            return JSON.parse(jsonMatch[0]);
        }
        return getFallbackLesson(day, jobRole);
    } catch (error) {
        console.error('Lesson Generation Error:', error);
        return getFallbackLesson(day, jobRole);
    }
}

function getFallbackLesson(day, jobRole) {
    return {
        title: `Day ${day}: ${jobRole} Fundamentals`,
        introduction: `Welcome to Day ${day} of your ${jobRole} learning journey. Today we'll cover essential concepts.`,
        keyPoints: [
            "Understanding the core concepts",
            "Key terminology and definitions",
            "Best practices and approaches",
            "Common challenges and solutions",
            "Practical applications"
        ],
        summary: `Today's lesson provided a solid foundation in ${jobRole} concepts. Continue practicing to reinforce your learning.`,
        quiz: [
            {
                question: "What is the most important aspect of ${jobRole}?",
                options: [
                    "A) Understanding the fundamentals",
                    "B) Memorizing theory",
                    "C) Following trends blindly",
                    "D) Working in isolation"
                ],
                answer: 0,
                explanation: "Understanding the fundamentals is crucial for building expertise in any field."
            },
            {
                question: "What is the best approach to learning ${jobRole}?",
                options: [
                    "A) Reading only theory",
                    "B) Practical application",
                    "C) Avoiding challenges",
                    "D) Working without feedback"
                ],
                answer: 1,
                explanation: "Practical application helps reinforce learning and build real-world skills."
            },
            {
                question: "How should you handle difficult concepts in ${jobRole}?",
                options: [
                    "A) Skip them",
                    "B) Memorize without understanding",
                    "C) Break them down and practice",
                    "D) Only learn from one source"
                ],
                answer: 2,
                explanation: "Breaking down complex concepts and practicing them is the most effective learning strategy."
            }
        ]
    };
}

function normalizeLessonForFrontend(rawLesson, day) {
    // Ensure the lesson has all required fields for the frontend
    const quiz = Array.isArray(rawLesson.quiz) ? rawLesson.quiz.map(q => ({
        question: q.question || '',
        options: Array.isArray(q.options) ? q.options : [],
        answer: typeof q.answer === 'number' ? q.answer : 0,
        explanation: q.explanation || ''
    })) : [];

    return {
        day,
        title: rawLesson.title || `Day ${day}`,
        introduction: rawLesson.introduction || '',
        keyPoints: Array.isArray(rawLesson.keyPoints) ? rawLesson.keyPoints : [],
        summary: rawLesson.summary || '',
        quiz: quiz.length > 0 ? quiz : getDefaultQuiz(day),
        completed: false,
        quizScore: null,
        notes: '',
        completedAt: null
    };
}

function getDefaultQuiz(day) {
    return [
        {
            question: `What is the main goal of this lesson?`,
            options: [
                "A) Understanding the basics",
                "B) Memorizing facts",
                "C) Passing the quiz",
                "D) Completing the course"
            ],
            answer: 0,
            explanation: "The main goal of each lesson is to build understanding of key concepts."
        },
        {
            question: `How should you approach this lesson?`,
            options: [
                "A) Skip to the quiz",
                "B) Read through and understand",
                "C) Just memorize answers",
                "D) Only read the summary"
            ],
            answer: 1,
            explanation: "Reading through and understanding the material is the best approach to learning."
        },
        {
            question: `What is the most important takeaway?`,
            options: [
                "A) Every detail is equally important",
                "B) Focus on practical applications",
                "C) The quiz is all that matters",
                "D) Speed is more important than understanding"
            ],
            answer: 1,
            explanation: "Focusing on practical applications helps build real-world skills."
        }
    ];
}

// ==================== ROUTES ====================


 registerMockInterviewRoutes(app);


// ===== RESUME ROUTES =====
app.post("/api/resume/upload", upload.single('resume'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No file uploaded' });
        }

        const { email, jobRole } = req.body;
        
        if (!email) {
            return res.status(400).json({ error: 'User email is required' });
        }

        const filePath = req.file.path;
        const fileUrl = `${req.protocol}://${req.get('host')}/uploads/${req.file.filename}`;

        const resumeData = {
            userEmail: email,
            jobRole: jobRole || 'Not specified',
            fileName: req.file.originalname,
            filePath: filePath,
            fileUrl: fileUrl,
            fileSize: req.file.size,
            fileType: req.file.mimetype,
            uploadedAt: new Date().toISOString(),
            status: 'pending'
        };

        const result = await resumesCollection.insertOne(resumeData);
        
        res.status(201).json({
            success: true,
            message: 'Resume uploaded successfully',
            data: {
                id: result.insertedId,
                fileUrl: fileUrl,
                fileName: req.file.originalname
            }
        });
    } catch (error) {
        console.error('Upload error:', error);
        res.status(500).json({ error: 'Failed to upload resume' });
    }
});

app.post("/api/resume/analyze", async (req, res) => {
    try {
        const { resumeId, jobRole } = req.body;
        
        if (!resumeId) {
            return res.status(400).json({ error: 'Resume ID is required' });
        }

        const resume = await resumesCollection.findOne({ _id: new ObjectId(resumeId) });
        
        if (!resume) {
            return res.status(404).json({ error: 'Resume not found' });
        }

        let resumeText = '';
        try {
            const fileContent = fs.readFileSync(resume.filePath, 'utf8');
            resumeText = fileContent;
        } catch (error) {
            console.error('Error reading file:', error);
            return res.status(400).json({ error: 'Could not read resume file' });
        }

        const analysis = await analyzeResumeWithAI(resumeText, jobRole || resume.jobRole || 'Not specified');

        await resumesCollection.updateOne(
            { _id: new ObjectId(resumeId) },
            {
                $set: {
                    analysis: analysis,
                    status: 'analyzed',
                    analyzedAt: new Date().toISOString()
                }
            }
        );

        res.json({
            success: true,
            data: analysis
        });
    } catch (error) {
        console.error('Analysis error:', error);
        res.status(500).json({ error: 'Failed to analyze resume' });
    }
});

app.get("/api/resume/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const resume = await resumesCollection.findOne({ _id: new ObjectId(id) });
        
        if (!resume) {
            return res.status(404).json({ error: 'Resume not found' });
        }

        res.json({ success: true, data: resume });
    } catch (error) {
        console.error('Error fetching resume:', error);
        res.status(500).json({ error: 'Failed to fetch resume' });
    }
});

app.get("/api/resumes/:email", async (req, res) => {
    try {
        const { email } = req.params;
        const resumes = await resumesCollection.find({ userEmail: email }).sort({ uploadedAt: -1 }).toArray();
        res.json({ success: true, data: resumes });
    } catch (error) {
        console.error('Error fetching resumes:', error);
        res.status(500).json({ error: 'Failed to fetch resumes' });
    }
});

app.delete("/api/resume/:id", async (req, res) => {
    try {
        const { id } = req.params;
        
        const resume = await resumesCollection.findOne({ _id: new ObjectId(id) });
        
        if (!resume) {
            return res.status(404).json({ 
                success: false, 
                error: 'Resume not found' 
            });
        }

        try {
            if (resume.filePath && fs.existsSync(resume.filePath)) {
                fs.unlinkSync(resume.filePath);
                console.log(`🗑️ File deleted: ${resume.filePath}`);
            }
        } catch (fileError) {
            console.error('Error deleting file:', fileError);
        }

        const result = await resumesCollection.deleteOne({ _id: new ObjectId(id) });
        
        if (result.deletedCount === 1) {
            res.json({ 
                success: true, 
                message: 'Resume deleted successfully' 
            });
        } else {
            res.status(404).json({ 
                success: false, 
                error: 'Resume not found' 
            });
        }
    } catch (error) {
        console.error('Error deleting resume:', error);
        res.status(500).json({ 
            success: false, 
            error: 'Failed to delete resume' 
        });
    }
});

// ===== LEARNING PLAN ROUTES =====
app.post('/api/learning-plan/create', async (req, res) => {
    try {
        const { userEmail, jobRole, totalDays } = req.body;
        
        if (!userEmail || !jobRole) {
            return res.status(400).json({ 
                success: false, 
                message: 'userEmail and jobRole are required' 
            });
        }

        const existingPlan = await learningPlansCollection.findOne({ 
            userEmail, 
            jobRole, 
            isActive: true 
        });
        
        if (existingPlan) {
            return res.json({ 
                success: true, 
                data: existingPlan,
                message: 'Using existing active plan'
            });
        }

        const days = Number(totalDays) || 7;

        console.log(`📚 Generating day 1 lesson for ${jobRole}...`);
        const rawLesson = await generateDailyLesson(jobRole, 1, days);
        const lesson1 = normalizeLessonForFrontend(rawLesson, 1);

        const plan = {
            userEmail,
            jobRole,
            totalDays: days,
            currentDay: 1,
            isActive: true,
            lessons: [lesson1],
            progress: {
                completedDays: 0,
                totalQuizzesPassed: 0,
                averageScore: 0,
                streak: 0,
                lastActivity: new Date().toISOString()
            },
            startedAt: new Date().toISOString(),
            lastUpdated: new Date().toISOString(),
            createdAt: new Date()
        };

        const result = await learningPlansCollection.insertOne(plan);
        plan._id = result.insertedId;

        console.log(`✅ Learning plan created for ${userEmail} (${jobRole})`);
        res.json({ 
            success: true, 
            data: plan,
            message: 'Learning plan created successfully'
        });

    } catch (error) {
        console.error('❌ Create Plan Error:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to create learning plan',
            error: error.message 
        });
    }
});

app.get('/api/learning-plan/today/:email', async (req, res) => {
    try {
        const { email } = req.params;
        
        const plan = await learningPlansCollection.findOne({ 
            userEmail: email, 
            isActive: true 
        });

        if (!plan) {
            const anyPlan = await learningPlansCollection.findOne(
                { userEmail: email },
                { sort: { createdAt: -1 } }
            );
            
            if (anyPlan) {
                return res.json({ 
                    success: true, 
                    data: { plan: anyPlan, isComplete: true },
                    message: 'Learning plan completed'
                });
            }
            
            return res.status(404).json({ 
                success: false, 
                message: 'No learning plan found for this user' 
            });
        }

        let currentLesson = plan.lessons.find(l => l.day === plan.currentDay);
        
        if (!currentLesson) {
            console.log(`📚 Generating day ${plan.currentDay} lesson for ${plan.jobRole}...`);
            const rawLesson = await generateDailyLesson(plan.jobRole, plan.currentDay, plan.totalDays);
            currentLesson = normalizeLessonForFrontend(rawLesson, plan.currentDay);

            await learningPlansCollection.updateOne(
                { _id: plan._id },
                { 
                    $push: { lessons: currentLesson },
                    $set: { lastUpdated: new Date().toISOString() }
                }
            );
            
            plan.lessons.push(currentLesson);
        }

        res.json({ 
            success: true, 
            data: { plan },
            message: 'Today\'s lesson retrieved successfully'
        });

    } catch (error) {
        console.error('❌ Fetch Today Plan Error:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to fetch today\'s lesson',
            error: error.message 
        });
    }
});

app.post('/api/learning-plan/complete-lesson', async (req, res) => {
    try {
        const { userEmail, lessonDay, quizAnswers, notes } = req.body;

        if (!userEmail || lessonDay === undefined || !Array.isArray(quizAnswers)) {
            return res.status(400).json({ 
                success: false, 
                message: 'userEmail, lessonDay, and quizAnswers are required' 
            });
        }

        const plan = await learningPlansCollection.findOne({ 
            userEmail, 
            isActive: true 
        });
        
        if (!plan) {
            return res.status(404).json({ 
                success: false, 
                message: 'Active learning plan not found' 
            });
        }

        const lessonIndex = plan.lessons.findIndex(l => l.day === lessonDay);
        if (lessonIndex === -1) {
            return res.status(404).json({ 
                success: false, 
                message: 'Lesson not found' 
            });
        }

        const lesson = plan.lessons[lessonIndex];
        const quiz = lesson.quiz || [];
        
        let correctCount = 0;
        const results = quiz.map((q, index) => {
            const userAnswer = quizAnswers[index];
            const isCorrect = userAnswer === q.answer;
            if (isCorrect) correctCount++;
            
            return {
                question: q.question,
                selected: userAnswer !== undefined ? userAnswer : null,
                correctIndex: q.answer,
                isCorrect,
                explanation: q.explanation || 'No explanation available'
            };
        });

        const quizScore = quiz.length > 0 ? Math.round((correctCount / quiz.length) * 100) : 0;

        const updatedLessons = [...plan.lessons];
        updatedLessons[lessonIndex] = {
            ...lesson,
            completed: true,
            quizScore,
            notes: notes || '',
            completedAt: new Date().toISOString()
        };

        const completedDays = updatedLessons.filter(l => l.completed).length;
        const scoredLessons = updatedLessons.filter(l => l.quizScore !== null);
        const averageScore = scoredLessons.length > 0 
            ? Math.round(scoredLessons.reduce((sum, l) => sum + l.quizScore, 0) / scoredLessons.length)
            : 0;
        
        const passedQuizzes = scoredLessons.filter(l => l.quizScore >= 70).length;

        const planFinished = completedDays >= plan.totalDays;

        const updateData = {
            lessons: updatedLessons,
            progress: {
                completedDays,
                totalQuizzesPassed: passedQuizzes,
                averageScore,
                streak: completedDays,
                lastActivity: new Date().toISOString()
            },
            lastUpdated: new Date().toISOString()
        };

        if (planFinished) {
            updateData.isActive = false;
            updateData.completedAt = new Date().toISOString();
        } else {
            const nextDay = lessonDay + 1;
            updateData.currentDay = nextDay;
        }

        await learningPlansCollection.updateOne(
            { _id: plan._id },
            { $set: updateData }
        );

        let nextLesson = null;
        if (!planFinished) {
            const nextDay = lessonDay + 1;
            let nextLessonData = updatedLessons.find(l => l.day === nextDay);
            
            if (!nextLessonData) {
                console.log(`📚 Pre-generating day ${nextDay} lesson for next session...`);
                const rawNextLesson = await generateDailyLesson(plan.jobRole, nextDay, plan.totalDays);
                nextLessonData = normalizeLessonForFrontend(rawNextLesson, nextDay);
                
                await learningPlansCollection.updateOne(
                    { _id: plan._id },
                    { $push: { lessons: nextLessonData } }
                );
            }
            
            nextLesson = nextLessonData;
        }

        res.json({
            success: true,
            data: {
                quizScore,
                results,
                planFinished,
                progress: updateData.progress,
                nextLesson
            },
            message: planFinished ? '🎉 All lessons completed!' : 'Lesson completed successfully'
        });

    } catch (error) {
        console.error('❌ Complete Lesson Error:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to complete lesson',
            error: error.message 
        });
    }
});

app.post('/api/learning-plan/next-lesson', async (req, res) => {
    try {
        const { userEmail } = req.body;

        if (!userEmail) {
            return res.status(400).json({ 
                success: false, 
                message: 'userEmail is required' 
            });
        }

        const plan = await learningPlansCollection.findOne({ 
            userEmail, 
            isActive: true 
        });
        
        if (!plan) {
            return res.status(404).json({ 
                success: false, 
                message: 'Active learning plan not found' 
            });
        }

        const nextDay = plan.currentDay + 1;
        
        if (nextDay > plan.totalDays) {
            await learningPlansCollection.updateOne(
                { _id: plan._id },
                { 
                    $set: { 
                        isActive: false,
                        completedAt: new Date().toISOString(),
                        lastUpdated: new Date().toISOString()
                    } 
                }
            );
            
            return res.json({ 
                success: true, 
                data: { finished: true },
                message: '🎉 All lessons completed!' 
            });
        }

        let nextLesson = plan.lessons.find(l => l.day === nextDay);
        
        if (!nextLesson) {
            console.log(`📚 Generating day ${nextDay} lesson for ${plan.jobRole}...`);
            const rawLesson = await generateDailyLesson(plan.jobRole, nextDay, plan.totalDays);
            nextLesson = normalizeLessonForFrontend(rawLesson, nextDay);
            
            await learningPlansCollection.updateOne(
                { _id: plan._id },
                { 
                    $push: { lessons: nextLesson },
                    $set: { 
                        currentDay: nextDay,
                        lastUpdated: new Date().toISOString()
                    }
                }
            );
        } else {
            await learningPlansCollection.updateOne(
                { _id: plan._id },
                { 
                    $set: { 
                        currentDay: nextDay,
                        lastUpdated: new Date().toISOString()
                    } 
                }
            );
        }

        res.json({ 
            success: true, 
            data: { 
                currentDay: nextDay,
                lesson: nextLesson 
            },
            message: 'Moved to next lesson'
        });

    } catch (error) {
        console.error('❌ Next Lesson Error:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Failed to move to next lesson',
            error: error.message 
        });
    }
});

// ===== COVER LETTER ROUTES =====
app.post('/api/cover-letter/generate', async (req, res) => {
    try {
        const data = req.body;

        if (!data.userEmail || !data.jobTitle || !data.companyName) {
            return res.status(400).json({ success: false, message: 'userEmail, jobTitle and companyName are required' });
        }

        const content = await generateCoverLetterAI(data);

        const doc = {
            userEmail: data.userEmail,
            name: data.name || '',
            email: data.email || '',
            phone: data.phone || '',
            location: data.location || '',
            photoUrl: data.photoUrl || '',

            companyName: data.companyName,
            jobTitle: data.jobTitle,
            jobPostUrl: data.jobPostUrl || '',
            jobLocation: data.jobLocation || '',

            education: data.education || '',
            skills: data.skills || '',
            experience: data.experience || '',
            projects: data.projects || '',
            github: data.github || '',
            portfolio: data.portfolio || '',
            linkedin: data.linkedin || '',

            whyJob: data.whyJob || '',
            whyHire: data.whyHire || '',
            tone: data.tone || 'professional',
            jobDescription: data.jobDescription || '',

            content,
            edited: false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };

        const result = await coverLettersCollection.insertOne(doc);
        doc._id = result.insertedId;

        res.status(201).json({ success: true, data: doc });
    } catch (error) {
        console.error('❌ Cover Letter Generate Error:', error);
        res.status(500).json({ success: false, message: 'Failed to generate cover letter' });
    }
});

app.post('/api/cover-letter/:id/regenerate', async (req, res) => {
    try {
        const { id } = req.params;
        const { tone } = req.body;

        const existing = await coverLettersCollection.findOne({ _id: new ObjectId(id) });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Cover letter not found' });
        }

        const dataForAI = { ...existing, tone: tone || existing.tone };
        const content = await generateCoverLetterAI(dataForAI);

        await coverLettersCollection.updateOne(
            { _id: new ObjectId(id) },
            { $set: { content, tone: dataForAI.tone, edited: false, updatedAt: new Date().toISOString() } }
        );

        res.json({ success: true, data: { content, tone: dataForAI.tone } });
    } catch (error) {
        console.error('❌ Regenerate Error:', error);
        res.status(500).json({ success: false, message: 'Failed to regenerate cover letter' });
    }
});

app.patch('/api/cover-letter/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { content } = req.body;

        if (!content || !content.trim()) {
            return res.status(400).json({ success: false, message: 'Content is required' });
        }

        await coverLettersCollection.updateOne(
            { _id: new ObjectId(id) },
            { $set: { content: content.trim(), edited: true, updatedAt: new Date().toISOString() } }
        );

        res.json({ success: true, message: 'Cover letter updated' });
    } catch (error) {
        console.error('❌ Edit Error:', error);
        res.status(500).json({ success: false, message: 'Failed to update cover letter' });
    }
});

app.get('/api/cover-letters/:email', async (req, res) => {
    try {
        const { email } = req.params;
        const letters = await coverLettersCollection.find({ userEmail: email }).sort({ createdAt: -1 }).toArray();
        res.json({ success: true, data: letters });
    } catch (error) {
        console.error('Error fetching cover letters:', error);
        res.status(500).json({ success: false, message: 'Failed to fetch cover letters' });
    }
});

// app.delete('/api/cover-letter/:id', async (req, res) => {
//     try {
//         const { id } = req.params;
//         const result = await coverLettersCollection.deleteOne({ _id: new ObjectId(id) });
//         if (result.deletedCount === 1) {
//             res.json({ success: true, message: 'Cover letter deleted' });
//         } else {
//             res.status(404).json({ success: false, message: 'Cover letter not found' });
//         }
//     } catch (error) {
//         console.error('Error deleting cover letter:', error);
//         res.status(500).json({ success: false, message: 'Failed to delete cover letter' });
//     }
// });

app.post('/api/cover-letter/upload-photo', uploadImage.single('photo'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'No photo uploaded' });
        }
        const photoUrl = `${req.protocol}://${req.get('host')}/uploads/${req.file.filename}`;
        res.json({ success: true, data: { photoUrl } });
    } catch (error) {
        console.error('Photo upload error:', error);
        res.status(500).json({ success: false, message: 'Failed to upload photo' });
    }
});

// ===== INTERVIEW QUESTIONS ROUTE =====
app.post("/api/generate-questions", async (req, res) => {
    try {
        const { jobRole, companyName } = req.body;
        
        if (!jobRole) {
            return res.status(400).json({ 
                success: false, 
                error: 'Job role is required' 
            });
        }

        const questions = await generateInterviewQA(jobRole, companyName);
        
        res.json({
            success: true,
            questions: questions,
            role: jobRole,
            company: companyName
        });
    } catch (error) {
        console.error('Error generating questions:', error);
        res.status(500).json({ 
            success: false, 
            error: 'Failed to generate interview questions' 
        });
    }
});

// ===== APPLICATION ROUTES =====
app.post("/application", async (req, res) => {
    try {
        const data = req.body;
        
        const result = await applicationsCollection.insertOne({
            ...data,
            reminderCount: 0,
            remindersSentToday: 0,
            lastReminderDate: null,
            interviewCompleted: false,
            createdAt: new Date().toISOString()
        });

        const dateValue = data.interviewDate || data.appDate;

        if (data.status === 'Interview' && dateValue) {
            const { daysLeft } = await analyzeInterviewDate(dateValue);
            if (daysLeft >= 0 && daysLeft <= 4) {
                setTimeout(async () => {
                    const sent = await sendDailyReminder({ ...data, _id: result.insertedId });
                    if (sent) {
                        const todayStr = new Date().toISOString().split('T')[0];
                        await applicationsCollection.updateOne(
                            { _id: result.insertedId },
                            {
                                $set: {
                                    lastReminderSent: new Date().toISOString(),
                                    lastReminderDate: todayStr
                                },
                                $inc: { remindersSentToday: 1, reminderCount: 1 }
                            }
                        );
                    }
                }, 2000);
            }
        }
        
        res.status(201).json({ 
            success: true, 
            data: result,
            message: 'Application added! Daily AI reminders will start today.'
        });
    } catch (error) {
        console.error('Error adding application:', error);
        res.status(500).json({ error: 'Failed to add application' });
    }
});

app.get("/application", async (req, res) => {
    try {
        const email = req.query.email;
        const query = { userEmail: email };
        const result = await applicationsCollection.find(query).toArray();
        res.json(result);
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch applications' });
    }
});

app.delete("/application/:id", async (req, res) => {
    try {
        const id = req.params.id;
        const query = { _id: new ObjectId(id) };
        const result = await applicationsCollection.deleteOne(query);
        res.json(result);
    } catch (error) {
        res.status(500).json({ error: 'Failed to delete application' });
    }
});

app.patch("/application/:id", async (req, res) => {
    try {
        const id = req.params.id;
        const updatedData = req.body;
        const query = { _id: new ObjectId(id) };

        const existing = await applicationsCollection.findOne(query);
        if (!existing) {
            return res.status(404).json({ error: 'Application not found' });
        }

        const dateChanged =
            (updatedData.interviewDate && updatedData.interviewDate !== existing.interviewDate) ||
            (updatedData.appDate && updatedData.appDate !== existing.appDate);
        const becameInterview = updatedData.status === 'Interview' && existing.status !== 'Interview';

        const updateDoc = { $set: { ...updatedData } };
        if (dateChanged || becameInterview) {
            updateDoc.$set.remindersSentToday = 0;
            updateDoc.$set.lastReminderDate = null;
        }

        const result = await applicationsCollection.updateOne(query, updateDoc);

        const merged = { ...existing, ...updatedData };
        const dateValue = getInterviewDate(merged);

        if (merged.status === 'Interview' && dateValue && (dateChanged || becameInterview)) {
            const { daysLeft } = await analyzeInterviewDate(dateValue);
            if (daysLeft >= 0 && daysLeft <= 4) {
                setTimeout(async () => {
                    const sent = await sendDailyReminder({ ...merged, _id: existing._id });
                    if (sent) {
                        const todayStr = new Date().toISOString().split('T')[0];
                        await applicationsCollection.updateOne(
                            { _id: existing._id },
                            {
                                $set: { lastReminderSent: new Date().toISOString(), lastReminderDate: todayStr },
                                $inc: { remindersSentToday: 1, reminderCount: 1 }
                            }
                        );
                    }
                }, 2000);
            }
        }

        res.json(result);
    } catch (error) {
        console.error('Error updating application:', error);
        res.status(500).json({ error: 'Failed to update application' });
    }
});

app.patch("/application/:id/complete", async (req, res) => {
    try {
        const id = req.params.id;
        const query = { _id: new ObjectId(id) };
        const updateDoc = { 
            $set: { 
                interviewCompleted: true,
                status: 'Completed',
                completedAt: new Date().toISOString()
            } 
        };
        const result = await applicationsCollection.updateOne(query, updateDoc);
        res.json({ success: true, data: result });
    } catch (error) {
        res.status(500).json({ error: 'Failed to mark as completed' });
    }
});

app.post("/api/send-reminder", async (req, res) => {
    try {
        const { applicationId } = req.body;
        const query = { _id: new ObjectId(applicationId) };
        const interview = await applicationsCollection.findOne(query);
        
        if (!interview) {
            return res.status(404).json({ error: 'Interview not found' });
        }
        
        await sendDailyReminder(interview);
        
        await applicationsCollection.updateOne(
            { _id: interview._id },
            { 
                $inc: { reminderCount: 1 },
                $set: { lastReminderSent: new Date().toISOString() }
            }
        );
        
        res.json({ 
            success: true, 
            message: `Daily reminder sent to ${interview.userEmail}` 
        });
    } catch (error) {
        res.status(500).json({ error: 'Failed to send reminder' });
    }
});

// ===== CRON JOBS =====
cron.schedule('*/15 * * * *', async () => {
    console.log('🧪 [TEST MODE] Reminder check (every 15 min)...');
    await sendDailyRemindersToAll();
});

async function sendDailyRemindersToAll() {
    try {
        const todayStr = new Date().toISOString().split('T')[0];

        const interviews = await applicationsCollection.find({
            status: 'Interview',
            interviewCompleted: { $ne: true }
        }).toArray();

        console.log(`🔍 Found ${interviews.length} interview-status applications to evaluate`);

        for (const interview of interviews) {
            const dateValue = getInterviewDate(interview);
            if (!dateValue) {
                console.log(`⚠️ Skipping ${interview.companyName} — no interview/app date on record`);
                continue;
            }

            const { daysLeft } = await analyzeInterviewDate(dateValue);

            if (daysLeft < 0 || daysLeft > 4) {
                continue;
            }

            const targetCount = daysLeft <= 1 ? 2 : 1;
            const sentToday = interview.lastReminderDate === todayStr ? (interview.remindersSentToday || 0) : 0;

            if (sentToday >= targetCount) {
                continue;
            }

            const sent = await sendDailyReminder(interview);
            if (!sent) continue;

            await applicationsCollection.updateOne(
                { _id: interview._id },
                {
                    $inc: { reminderCount: 1 },
                    $set: {
                        lastReminderSent: new Date().toISOString(),
                        lastReminderDate: todayStr,
                        remindersSentToday: sentToday + 1
                    }
                }
            );

            console.log(`✅ Reminder ${sentToday + 1}/${targetCount} sent to ${interview.userEmail} for ${interview.companyName}`);
        }
    } catch (error) {
        console.error('Error in sendDailyRemindersToAll:', error);
    }
}

// ===== ROOT ROUTE =====
app.get("/", (req, res) => {
    res.send("🚀 CareerTrack AI Server Running");
});

app.use((err, req, res, next) => {
    console.error('❌ Unhandled server error:', err);
    if (res.headersSent) return next(err);
    res.status(err.status || 500).json({
        success: false,
        message: err.message || 'Internal server error'
    });
});


if (require.main === module) {
    app.listen(port, () => {
        console.log(`🚀 Server running on port ${port}`);
    });
}

module.exports = app;