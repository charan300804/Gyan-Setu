'use client';

import { DashboardLayout } from '@/components/dashboard/dashboard-layout';
import type { NavItem, Course } from '@/lib/types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import Image from 'next/image';
import { PlaceHolderImages } from '@/lib/placeholder-images';
import { ArrowLeft, BookOpen, CheckCircle2, Clock, FileText, Trophy } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from '@/lib/firebase';
import { useOfflineSync } from '@/components/offline/offline-sync-provider';
import { useToast } from '@/hooks/use-toast';

const studentNavItems: NavItem[] = [
    { title: 'Home', href: '/', icon: 'Home' },
    { title: 'Dashboard', href: '/student', icon: 'LayoutDashboard' },
    { title: 'Courses', href: '/student/courses', icon: 'BookOpen' },
    { title: 'Quizzes', href: '/student/quiz', icon: 'Trophy' },
];

export default function CourseDetailPage() {
    const params = useParams<{ courseId: string }>();
    const courseId = Array.isArray(params?.courseId) ? params.courseId[0] : params?.courseId ?? '';
    const [course, setCourse] = useState<Course | null>(null);
    const [loading, setLoading] = useState(true);
    const { isOnline, cacheCourses, getCachedCourse, saveCourseProgress } = useOfflineSync();
    const { toast } = useToast();

    useEffect(() => {
        async function fetchCourse() {
            setLoading(true);
            try {
                const docRef = doc(db, 'courses', courseId);
                const docSnap = await getDoc(docRef);
                if (docSnap.exists()) {
                    const loaded = { id: docSnap.id, ...docSnap.data() } as Course;
                    setCourse(loaded);
                    await cacheCourses([loaded]);
                } else {
                    const cached = await getCachedCourse(courseId);
                    if (cached) setCourse(cached);
                }
            } catch {
                const cached = await getCachedCourse(courseId);
                if (cached) setCourse(cached);
            } finally {
                setLoading(false);
            }
        }
        if (courseId) {
            fetchCourse();
        }
    }, [courseId, cacheCourses, getCachedCourse]);

    const handleAdvanceProgress = async () => {
        if (!course) return;
        const step = course.modules > 0 ? Math.ceil(100 / course.modules) : 25;
        const nextProgress = Math.min(100, course.progress + step);
        const completedModules = Math.min(
            course.modules,
            Math.round((nextProgress / 100) * course.modules)
        );
        const updatedCourse: Course = { ...course, progress: nextProgress };
        setCourse(updatedCourse);
        await cacheCourses([updatedCourse]);
        await saveCourseProgress({
            courseId: course.id,
            studentId: auth.currentUser?.uid || 'local-student',
            title: course.title,
            progress: nextProgress,
            completedModules,
        });
        toast({
            title: isOnline ? 'Progress Synced' : 'Progress Saved Offline',
            description: isOnline
                ? `Updated "${course.title}" to ${nextProgress}%.`
                : `Saved ${nextProgress}% locally in IndexedDB. It will sync automatically when online.`,
        });
    };

    if (loading) {
        return (
            <DashboardLayout navItems={studentNavItems}>
                <div className="flex flex-col items-center justify-center h-full">
                    <p className="text-2xl font-bold">Loading course...</p>
                </div>
            </DashboardLayout>
        );
    }

    if (!course) {
        return (
            <DashboardLayout navItems={studentNavItems}>
                <div className="flex flex-col items-center justify-center h-full">
                    <p className="text-2xl font-bold">Course not found.</p>
                    <Button variant="link" asChild>
                        <Link href="/student/courses">Go back to courses</Link>
                    </Button>
                </div>
            </DashboardLayout>
        );
    }

    const image = PlaceHolderImages.find(img => img.id === course.imageId);

  return (
    <DashboardLayout navItems={studentNavItems}>
        <div className="space-y-6">
            <div>
                <Button variant="ghost" asChild className='mb-4'>
                    <Link href="/student/courses"><ArrowLeft className="mr-2 h-4 w-4" /> Back to Courses</Link>
                </Button>
                <div className="relative h-64 w-full rounded-lg overflow-hidden border">
                    {image && <Image src={image.imageUrl} alt={course.title} fill className="object-cover" />}
                </div>
            </div>
            
            <Card>
                <CardHeader>
                    <div className="flex flex-col md:flex-row justify-between md:items-start gap-4">
                        <div>
                            <Badge variant="secondary" className='mb-2'>{course.language}</Badge>
                            <CardTitle className="text-3xl font-bold font-headline">{course.title}</CardTitle>
                            <CardDescription className="mt-2 text-base">{course.description}</CardDescription>
                        </div>
                        <div className="flex-shrink-0 w-full md:w-64">
                             {course.progress > 0 && (
                                <div className='mb-4'>
                                    <div className="flex justify-between items-center mb-1">
                                        <span className="text-sm font-medium text-muted-foreground">Your Progress</span>
                                        <span className="text-sm font-bold text-primary">{course.progress}%</span>
                                    </div>
                                    <Progress value={course.progress} className="h-2" />
                                </div>
                            )}
                            <div className="space-y-2">
                                {course.progress < 100 && (
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        className="w-full"
                                        onClick={() => void handleAdvanceProgress()}
                                    >
                                        <CheckCircle2 className="mr-2 h-4 w-4" />
                                        Complete Next Module
                                    </Button>
                                )}
                                <Button asChild className="w-full">
                                    <Link href="/student/quiz">
                                        <Trophy className="mr-2 h-4 w-4" />
                                        {course.progress > 0 ? 'Continue to Quiz' : 'Start Quiz'}
                                    </Link>
                                </Button>
                            </div>
                        </div>
                    </div>
                </CardHeader>
                <CardContent>
                    <div className="mt-6 border-t pt-6 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                        <InfoItem icon={<BookOpen />} label="Modules" value={`${course.modules} learning modules`} />
                        <InfoItem icon={<Clock />} label="Estimated Time" value="2-3 hours" />
                        <InfoItem icon={<FileText />} label="Resources" value="Videos & Notes" />
                    </div>
                    <div className="mt-8 border-t pt-6">
                        <h3 className="text-xl font-bold font-headline mb-4">Course Content</h3>
                        <p className="text-muted-foreground">
                            Course content and modules would be displayed here. For now, please proceed to the quiz.
                        </p>
                    </div>
                </CardContent>
            </Card>
        </div>
    </DashboardLayout>
  );
}

function InfoItem({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
    return (
        <div className="flex items-center gap-4">
            <div className="p-3 bg-muted rounded-md text-primary">
                {icon}
            </div>
            <div>
                <p className="text-sm text-muted-foreground">{label}</p>
                <p className="font-semibold">{value}</p>
            </div>
        </div>
    )
}
