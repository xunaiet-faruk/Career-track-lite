const express = require('express');
const app = express();
const port = process.env.PORT || 3000;
const cors = require('cors');
require('dotenv').config();
const dns = require('dns');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const nodemailer = require('nodemailer');
const cron = require('node-cron');
const { GoogleGenerativeAI } = require('@google/generative-ai');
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

async function run() {
    try {
        await client.connect();
        await client.db("admin").command({ ping: 1 });
        console.log("✅ Connected to MongoDB");
        applicationsCollection = client.db("careerTrackLiteDB").collection("addapplication");
        resumesCollection = client.db("careerTrackLiteDB").collection("resumes");
        console.log("📁 Collection ready");
    } catch (error) {
        console.error("❌ MongoDB Connection Error:", error);
    }
}
run().catch(console.dir);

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

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });

async function analyzeInterviewDate(interviewDate) {
    const today = new Date();
    const interview = new Date(interviewDate);
    const diffTime = interview - today;
    const daysLeft = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    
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

async function generateInterviewQA(jobRole, companyName) {
    const prompt = `
        Generate exactly 10 common interview questions and answers for a "${jobRole}" position at "${companyName}".
        
        Return ONLY a JSON array. Each object must have "question" and "answer" fields.
        Example: [{"question":"Tell me about yourself?","answer":"I am a passionate..."}]
        
        Make questions specific to ${jobRole} role. Include both technical and behavioral questions.
    `;

    try {
        const result = await model.generateContent(prompt);
        const response = await result.response;
        const text = response.text();
        
        const jsonMatch = text.match(/\[[\s\S]*\]/);
        if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            if (Array.isArray(parsed) && parsed.length > 0) {
                return parsed;
            }
        }
        
        return getFallbackQuestions(jobRole);
    } catch (error) {
        console.error('AI QA Error:', error);
        return getFallbackQuestions(jobRole);
    }
}

function getFallbackQuestions(jobRole) {
    const role = jobRole.toLowerCase();
    let questions = [];
    
    if (role.includes('frontend') || role.includes('react')) {
        questions = [
            { question: "Tell me about yourself and your experience with frontend development?", answer: "I am a passionate frontend developer with expertise in React, JavaScript, and modern web technologies..." },
            { question: "What are the key features of React?", answer: "React key features include Virtual DOM, JSX, Component-based architecture, One-way data binding, Hooks..." },
            { question: "Explain the difference between state and props in React.", answer: "Props are read-only data passed from parent to child components. State is mutable data managed within a component..." },
            { question: "What is the virtual DOM and how does it work?", answer: "Virtual DOM is a lightweight copy of the real DOM. React uses it to track changes and efficiently update only the changed parts..." },
            { question: "Explain useEffect hook with an example.", answer: "useEffect is used for side effects like API calls, subscriptions, or DOM manipulation..." },
            { question: "What is JSX and why is it used?", answer: "JSX is a syntax extension for JavaScript that allows writing HTML-like code in React..." },
            { question: "How do you handle state management in large React applications?", answer: "For large applications, I use Redux, Context API, or Zustand..." },
            { question: "Explain the concept of lifting state up in React.", answer: "Lifting state up means moving shared state to the closest common ancestor component..." },
            { question: "What are React Hooks and why are they useful?", answer: "Hooks are functions that let you use state and lifecycle features in functional components..." },
            { question: "How do you optimize performance in React applications?", answer: "I use React.memo, useMemo, useCallback, code splitting, lazy loading..." }
        ];
    } else {
        questions = [
            { question: "Tell me about yourself?", answer: "I am a passionate professional with experience in my field..." },
            { question: "Why do you want to work at our company?", answer: "I admire your company's innovation and culture..." },
            { question: "What are your greatest strengths?", answer: "My greatest strengths are problem-solving, teamwork, and adaptability..." },
            { question: "Where do you see yourself in 5 years?", answer: "I see myself growing as a professional, taking on more responsibilities..." },
            { question: "How do you handle pressure and deadlines?", answer: "I prioritize tasks, communicate clearly, and work efficiently..." },
            { question: "Tell me about a challenge you faced at work.", answer: "I faced a challenging project where we had to deliver in a tight deadline..." },
            { question: "Why should we hire you?", answer: "I bring a unique combination of technical skills and soft skills..." },
            { question: "What is your approach to problem-solving?", answer: "I break down problems into smaller parts, analyze each part..." },
            { question: "How do you stay updated with industry trends?", answer: "I follow industry blogs, attend webinars, take online courses..." },
            { question: "Do you have any questions for us?", answer: "I would like to know about the team culture, growth opportunities..." }
        ];
    }
    return questions;
}

async function generateAIReminder(interview, daysLeft, status) {
    const prompt = `
        You are an AI Career Assistant. Create a professional, encouraging interview reminder.
        
        Interview Details:
        - Company: ${interview.companyName}
        - Role: ${interview.jobRole || 'Not specified'}
        - Interview Date: ${interview.interviewDate || 'Not specified'}
        - Interview Time: ${interview.interviewTime || 'Not specified'}
        - Days Left: ${daysLeft} days
        
        Create a personalized reminder that includes:
        1. A warm, professional greeting
        2. Countdown
        3. Specific preparation tips
        4. Motivational closing
        
        Keep it concise but comprehensive. Format as plain text with clear sections.
    `;

    try {
        const result = await model.generateContent(prompt);
        const response = await result.response;
        return response.text();
    } catch (error) {
        console.error('AI Error:', error);
        return `📢 Interview Reminder for ${interview.companyName}
        
        ⏰ ${daysLeft} days remaining until your interview.
        
        📋 Quick Tips:
        • Research ${interview.companyName} thoroughly
        • Review your resume and key achievements
        • Practice common interview questions
        • Test your tech setup
        
        💪 You've got this! Good luck!`;
    }
}

async function sendDailyReminder(interview) {
    try {
        const { daysLeft, status } = await analyzeInterviewDate(interview.interviewDate);
        
        if (daysLeft < 0 || interview.interviewCompleted) {
            return;
        }

        const aiMessage = await generateAIReminder(interview, daysLeft, status);
        const userName = interview.userEmail?.split('@')[0] || 'User';
        
        let qaHtml = '';
        if (interview.jobRole) {
            const qaData = await generateInterviewQA(interview.jobRole, interview.companyName);
            if (qaData && qaData.length > 0) {
                qaHtml = `
                    <div style="background: #f0fdf4; padding: 20px; border-radius: 12px; margin: 20px 0; border-left: 4px solid #22c55e;">
                        <h3 style="color: #166534; margin: 0 0 15px 0;">🎯 Top Interview Questions & Answers for ${interview.jobRole}</h3>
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
                            ${interview.jobRole ? `<p><strong>🎯 Role:</strong> ${interview.jobRole}</p>` : ''}
                            <p><strong>📅 Date:</strong> ${interview.interviewDate || 'Not specified'}</p>
                            <p><strong>⏰ Time:</strong> ${interview.interviewTime || 'Not specified'}</p>
                        </div>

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
            subject: `📚 Day ${daysLeft} - ${interview.companyName} Interview Prep (${interview.jobRole})`,
            html: html
        });

        console.log(`✅ Daily reminder sent to ${interview.userEmail}`);
        return true;
    } catch (error) {
        console.error(`❌ Failed to send email:`, error);
        return false;
    }
}

// ==================== AI Resume Review Functions ====================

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
        const result = await model.generateContent(prompt);
        const response = await result.response;
        const text = response.text();
        
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            return JSON.parse(jsonMatch[0]);
        }
        return getFallbackResumeAnalysis();
    } catch (error) {
        console.error('AI Resume Analysis Error:', error);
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

// ==================== API Routes for Resume ====================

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

// ==================== CRON JOBS ====================

cron.schedule('0 9,12,15 * * *', async () => {
    console.log('🔍 Checking for active interviews...');
    await sendDailyRemindersToAll();
});

cron.schedule('0 7 * * *', async () => {
    console.log('🌅 Early morning interview check...');
    await sendDailyRemindersToAll();
});

async function sendDailyRemindersToAll() {
    try {
        const today = new Date().toISOString().split('T')[0];
        
        const interviews = await applicationsCollection.find({
            status: 'Interview',
            interviewCompleted: { $ne: true },
            interviewDate: { $gte: today }
        }).toArray();

        console.log(`📧 Found ${interviews.length} active interviews for daily reminder`);

        for (const interview of interviews) {
            const lastSent = interview.lastReminderSent;
            const todayStr = new Date().toISOString().split('T')[0];
            
            if (!lastSent || !lastSent.includes(todayStr)) {
                await sendDailyReminder(interview);
                
                await applicationsCollection.updateOne(
                    { _id: interview._id },
                    { 
                        $inc: { reminderCount: 1 },
                        $set: { lastReminderSent: new Date().toISOString() }
                    }
                );
            }
        }
    } catch (error) {
        console.error('Error in sendDailyRemindersToAll:', error);
    }
}

// ==================== Original API Routes ====================

app.post("/application", async (req, res) => {
    try {
        const data = req.body;
        
        const result = await applicationsCollection.insertOne({
            ...data,
            reminderCount: 0,
            interviewCompleted: false,
            createdAt: new Date().toISOString()
        });
        
        if (data.interviewDate) {
            const { daysLeft, status } = await analyzeInterviewDate(data.interviewDate);
            if (daysLeft >= 0) {
                setTimeout(async () => {
                    await sendDailyReminder(data);
                    await applicationsCollection.updateOne(
                        { _id: result.insertedId },
                        { $set: { lastReminderSent: new Date().toISOString() } }
                    );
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
        const updateDoc = { $set: updatedData };
        const result = await applicationsCollection.updateOne(query, updateDoc);
        res.json(result);
    } catch (error) {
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

app.get("/", (req, res) => {
    res.send("🚀 CareerTrack AI Server Running");
});

app.listen(port, () => {
    console.log(`🚀 Server running on port ${port}`);
    console.log('🤖 AI Interview Reminder System Active');
    console.log('📅 Daily reminders at 7:00 AM, 9:00 AM, 12:00 PM, 3:00 PM');
    console.log('📄 AI Resume Review System Active');
});