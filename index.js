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

// ==================== DATABASE CONNECTION ====================
async function run() {
    try {
        await client.connect();
        await client.db("admin").command({ ping: 1 });
        console.log("✅ Connected to MongoDB");
        
        applicationsCollection = client.db("careerTrackLiteDB").collection("addapplication");
        resumesCollection = client.db("careerTrackLiteDB").collection("resumes");
        learningPlansCollection = client.db("careerTrackLiteDB").collection("learningplans");
        
        console.log("📁 Collections ready:");
        console.log("  - applications: ✅");
        console.log("  - resumes: ✅");
        console.log("  - learningPlans: ✅");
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
const GEMINI_MODEL = 'gemini-2.5-flash';

async function generateWithGemini(prompt) {
    const response = await genAI.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt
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
            answer: `I worked on a complex ${jobRole} project where I had to [specific challenge]. I overcame this by [specific solution], resulting in [positive outcome].`
        },
        {
            question: `What tools and technologies do you use in ${jobRole}?`,
            answer: `I use industry-standard tools including [list tools]. I'm also proficient in [additional technologies] that complement my ${jobRole} work.`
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
            answer: `I believe in open communication, regular updates, and collaborative problem-solving. I use tools like Slack, Jira, and GitHub for effective teamwork.`
        },
        {
            question: `What's your biggest achievement in ${jobRole}?`,
            answer: `My biggest achievement was [specific achievement] that resulted in [quantifiable outcome] and was recognized by [management/clients].`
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

    return genericQuestions.map(q => ({
        question: q.question,
        answer: q.answer.replace(/\[.*?\]/g, match => {
            if (match.includes('specific challenge')) {
                return `a ${jobRole} challenge requiring innovative solutions`;
            } else if (match.includes('specific solution')) {
                return `implementing best practices and leveraging my ${jobRole} expertise`;
            } else if (match.includes('positive outcome')) {
                return `delivering the project on time and exceeding expectations`;
            } else if (match.includes('list tools')) {
                return `${jobRole} tools like [specific tools for this role]`;
            } else if (match.includes('additional technologies')) {
                return `complementary technologies`;
            } else if (match.includes('specific achievement')) {
                return `successfully delivering a ${jobRole} project that saved time and resources`;
            } else if (match.includes('quantifiable outcome')) {
                return `measurable improvements in efficiency and quality`;
            } else if (match.includes('management/clients')) {
                return `my team and clients`;
            }
            return match;
        })
    }));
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

function getFallbackQuestions(jobRole) {
    const role = (jobRole || '').toLowerCase();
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

// ==================== AI LEARNING PLAN FUNCTIONS ====================
async function generateDailyLesson(jobRole, day, totalDays) {
    const prompt = `
You are an expert career coach and technical trainer. Create a daily learning lesson for a "${jobRole}" professional.

Day ${day} of ${totalDays} days learning plan.

Create a comprehensive daily lesson with:

1. **Lesson Title**: Catchy and professional title
2. **Learning Objectives**: 3-5 specific objectives for today
3. **Main Topic**: Detailed explanation of today's topic (200-300 words)
4. **Key Concepts**: 5-7 bullet points of key takeaways
5. **Practical Exercise**: A hands-on task to practice
6. **Resources**: 3-5 recommended resources (articles, videos, documentation)
7. **Quiz**: 3 multiple choice questions with answers
8. **Daily Challenge**: A challenging task to push skills

Make it specific to ${jobRole} role. Content should be practical, actionable, and career-focused.

Return ONLY a JSON object with this structure:
{
    "title": "Lesson title",
    "objectives": ["objective1", "objective2", ...],
    "mainTopic": "Detailed explanation...",
    "keyConcepts": ["concept1", "concept2", ...],
    "practicalExercise": "Exercise description...",
    "resources": ["Resource 1", "Resource 2", ...],
    "quiz": [
        {"question": "Q1?", "options": ["A", "B", "C", "D"], "answer": 0},
        {"question": "Q2?", "options": ["A", "B", "C", "D"], "answer": 1}
    ],
    "dailyChallenge": "Challenge description..."
}`;

    try {
        console.log(`🤖 Generating Day ${day} lesson for ${jobRole}...`);
        const response = await generateWithGemini(prompt);
        
        const jsonMatch = response.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            return JSON.parse(jsonMatch[0]);
        }
        return getFallbackLesson(day, jobRole);
    } catch (error) {
        console.error('AI Lesson Error:', error.message);
        return getFallbackLesson(day, jobRole);
    }
}

function getFallbackLesson(day, jobRole) {
    return {
        title: `Day ${day}: Mastering ${jobRole} Fundamentals`,
        objectives: [
            `Understand core ${jobRole} concepts`,
            `Learn practical ${jobRole} techniques`,
            `Apply knowledge to real-world scenarios`
        ],
        mainTopic: `Today we'll explore essential ${jobRole} skills and best practices...`,
        keyConcepts: [
            `Core ${jobRole} principles`,
            `Best practices and patterns`,
            `Common tools and technologies`
        ],
        practicalExercise: `Practice implementing a ${jobRole} feature...`,
        resources: [
            `Official ${jobRole} documentation`,
            `Online course on ${jobRole}`,
            `Community forums and discussions`
        ],
        quiz: [
            {
                question: `What is the most important skill for ${jobRole}?`,
                options: ['Technical skills', 'Communication', 'Problem-solving', 'All of the above'],
                answer: 3
            }
        ],
        dailyChallenge: `Build a small project using ${jobRole} skills...`
    };
}

// ==================== AI REMINDER FUNCTIONS ====================
async function generateAIReminder(interview, daysLeft, status) {
    const dateValue = getInterviewDate(interview);
    const roleValue = getJobRole(interview);

    const prompt = `
        You are an AI Career Assistant. Create a professional, encouraging interview reminder.
        
        Interview Details:
        - Company: ${interview.companyName}
        - Role: ${roleValue || 'Not specified'}
        - Interview Date: ${dateValue || 'Not specified'}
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
        return await generateWithGemini(prompt);
    } catch (error) {
        console.error('AI Reminder Error:', error.message);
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

// ==================== API ROUTES ====================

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

// ===== LEARNING PLAN ROUTES =====
app.post("/api/learning-plan/create", async (req, res) => {
    try {
        const { userEmail, jobRole, totalDays = 30 } = req.body;
        
        if (!userEmail || !jobRole) {
            return res.status(400).json({ 
                success: false, 
                error: 'User email and job role are required' 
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
                message: 'Existing learning plan found' 
            });
        }

        const day1Lesson = await generateDailyLesson(jobRole, 1, totalDays);

        const plan = {
            userEmail,
            jobRole,
            totalDays,
            currentDay: 1,
            isActive: true,
            startedAt: new Date().toISOString(),
            lastUpdated: new Date().toISOString(),
            lessons: [
                {
                    day: 1,
                    ...day1Lesson,
                    completed: false,
                    completedAt: null,
                    quizScore: null,
                    notes: ''
                }
            ],
            progress: {
                completedDays: 0,
                totalQuizzesPassed: 0,
                averageScore: 0,
                streak: 0,
                lastActivity: new Date().toISOString()
            }
        };

        const result = await learningPlansCollection.insertOne(plan);
        
        res.status(201).json({
            success: true,
            data: { ...plan, _id: result.insertedId },
            message: 'Learning plan created successfully!'
        });
    } catch (error) {
        console.error('Error creating learning plan:', error);
        res.status(500).json({ 
            success: false, 
            error: 'Failed to create learning plan' 
        });
    }
});

app.get("/api/learning-plan/today/:userEmail", async (req, res) => {
    try {
        const { userEmail } = req.params;
        
        const plan = await learningPlansCollection.findOne({ 
            userEmail, 
            isActive: true 
        });

        if (!plan) {
            return res.status(404).json({ 
                success: false, 
                error: 'No active learning plan found' 
            });
        }

        const today = new Date().toISOString().split('T')[0];
        const lastUpdated = new Date(plan.lastUpdated).toISOString().split('T')[0];

        if (today !== lastUpdated && plan.currentDay < plan.totalDays) {
            const newDay = plan.currentDay + 1;
            const newLesson = await generateDailyLesson(
                plan.jobRole, 
                newDay, 
                plan.totalDays
            );

            plan.lessons.push({
                day: newDay,
                ...newLesson,
                completed: false,
                completedAt: null,
                quizScore: null,
                notes: ''
            });

            plan.currentDay = newDay;
            plan.lastUpdated = new Date().toISOString();

            await learningPlansCollection.updateOne(
                { _id: plan._id },
                { 
                    $set: { 
                        currentDay: newDay,
                        lastUpdated: plan.lastUpdated,
                        lessons: plan.lessons
                    } 
                }
            );
        }

        const todayLesson = plan.lessons.find(l => l.day === plan.currentDay);
        
        res.json({
            success: true,
            data: {
                plan: {
                    ...plan,
                    todayLesson,
                    progress: plan.progress
                }
            }
        });
    } catch (error) {
        console.error('Error fetching today\'s lesson:', error);
        res.status(500).json({ 
            success: false, 
            error: 'Failed to fetch learning plan' 
        });
    }
});

app.post("/api/learning-plan/complete-lesson", async (req, res) => {
    try {
        const { userEmail, lessonDay, quizAnswers, notes } = req.body;
        
        const plan = await learningPlansCollection.findOne({ 
            userEmail, 
            isActive: true 
        });

        if (!plan) {
            return res.status(404).json({ 
                success: false, 
                error: 'No active learning plan found' 
            });
        }

        const lessonIndex = plan.lessons.findIndex(l => l.day === lessonDay);
        if (lessonIndex === -1) {
            return res.status(404).json({ 
                success: false, 
                error: 'Lesson not found' 
            });
        }

        const lesson = plan.lessons[lessonIndex];
        
        let quizScore = null;
        if (quizAnswers && lesson.quiz) {
            let correct = 0;
            lesson.quiz.forEach((q, i) => {
                if (quizAnswers[i] === q.answer) correct++;
            });
            quizScore = Math.round((correct / lesson.quiz.length) * 100);
        }

        plan.lessons[lessonIndex].completed = true;
        plan.lessons[lessonIndex].completedAt = new Date().toISOString();
        plan.lessons[lessonIndex].quizScore = quizScore;
        if (notes) plan.lessons[lessonIndex].notes = notes;

        plan.progress.completedDays += 1;
        if (quizScore !== null && quizScore >= 70) {
            plan.progress.totalQuizzesPassed += 1;
        }
        
        const allScores = plan.lessons
            .filter(l => l.quizScore !== null)
            .map(l => l.quizScore);
        if (allScores.length > 0) {
            plan.progress.averageScore = Math.round(
                allScores.reduce((a, b) => a + b, 0) / allScores.length
            );
        }

        const today = new Date().toISOString().split('T')[0];
        const lastActivity = new Date(plan.progress.lastActivity).toISOString().split('T')[0];
        if (today === lastActivity) {
            plan.progress.streak += 1;
        } else {
            const yesterday = new Date();
            yesterday.setDate(yesterday.getDate() - 1);
            const yesterdayStr = yesterday.toISOString().split('T')[0];
            if (lastActivity === yesterdayStr) {
                plan.progress.streak += 1;
            } else {
                plan.progress.streak = 1;
            }
        }
        plan.progress.lastActivity = new Date().toISOString();

        if (plan.progress.completedDays >= plan.totalDays) {
            plan.isActive = false;
            plan.completedAt = new Date().toISOString();
        }

        await learningPlansCollection.updateOne(
            { _id: plan._id },
            { 
                $set: { 
                    lessons: plan.lessons,
                    progress: plan.progress,
                    isActive: plan.isActive,
                    completedAt: plan.completedAt
                } 
            }
        );

        res.json({
            success: true,
            data: {
                completed: true,
                quizScore: quizScore,
                progress: plan.progress,
                message: quizScore >= 70 ? '🎉 Great job! Lesson completed!' : '📚 Lesson completed! Keep practicing!'
            }
        });
    } catch (error) {
        console.error('Error completing lesson:', error);
        res.status(500).json({ 
            success: false, 
            error: 'Failed to complete lesson' 
        });
    }
});

app.get("/api/learning-plan/overview/:userEmail", async (req, res) => {
    try {
        const { userEmail } = req.params;
        
        const plan = await learningPlansCollection.findOne({ 
            userEmail 
        });

        if (!plan) {
            return res.status(404).json({ 
                success: false, 
                error: 'No learning plan found' 
            });
        }

        const totalLessons = plan.lessons.length;
        const completedLessons = plan.lessons.filter(l => l.completed).length;
        const completionRate = totalLessons > 0 ? Math.round((completedLessons / plan.totalDays) * 100) : 0;

        res.json({
            success: true,
            data: {
                plan: {
                    jobRole: plan.jobRole,
                    totalDays: plan.totalDays,
                    currentDay: plan.currentDay,
                    isActive: plan.isActive,
                    startedAt: plan.startedAt,
                    completedAt: plan.completedAt
                },
                progress: {
                    ...plan.progress,
                    completionRate,
                    totalLessons,
                    completedLessons
                },
                recentLessons: plan.lessons.slice(-5).reverse()
            }
        });
    } catch (error) {
        console.error('Error fetching overview:', error);
        res.status(500).json({ 
            success: false, 
            error: 'Failed to fetch overview' 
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

// ===== START SERVER =====
app.listen(port, () => {
    console.log(`🚀 Server running on port ${port}`);
    console.log('🤖 AI Interview Reminder System Active');
    console.log('📅 Daily reminders at 7:00 AM, 9:00 AM, 12:00 PM, 3:00 PM');
    console.log('📄 AI Resume Review System Active');
    console.log('📚 AI Daily Learning Plan System Active');
});